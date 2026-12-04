use crate::ai::{chat_completion, parse_json_value};
use crate::credentials::{ai_endpoint, load_ai_api_key, load_translation_api_key, local_ai};
use crate::db::Database;
use crate::models::{
    effective_translation_target, AiConfig, TranslateSegmentsRequest, TranslateSegmentsResponse,
    TranslationConfig, TranslationTestResult,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

pub fn provider_display_name(provider: &str) -> &'static str {
    match provider {
        "ai" => "AI 助手",
        "deepl" => "DeepL",
        "microsoft" => "微软翻译",
        "custom_llm" => "自定义 AI 翻译",
        _ => "Google 翻译",
    }
}

fn google_target_code(code: &str) -> &str {
    match code {
        "zh-CN" | "zh" | "zh-Hans" => "zh-CN",
        "zh-TW" | "zh-Hant" => "zh-TW",
        other => other,
    }
}

pub(crate) fn deepl_target_code(code: &str) -> String {
    match code {
        "zh-CN" | "zh" | "zh-Hans" => "ZH-HANS".to_string(),
        "zh-TW" | "zh-Hant" => "ZH-HANT".to_string(),
        "en" | "en-US" => "EN-US".to_string(),
        "en-GB" => "EN-GB".to_string(),
        "pt" | "pt-PT" => "PT-PT".to_string(),
        "pt-BR" => "PT-BR".to_string(),
        other => other.split('-').next().unwrap_or(other).to_ascii_uppercase(),
    }
}

pub(crate) fn microsoft_target_code(code: &str) -> &str {
    match code {
        "zh-CN" | "zh" => "zh-Hans",
        "zh-TW" => "zh-Hant",
        other => other,
    }
}

pub(crate) fn target_language_prompt_name(code: &str) -> &'static str {
    match code {
        "zh-CN" | "zh" | "zh-Hans" => "简体中文 (Simplified Chinese)",
        "zh-TW" | "zh-Hant" => "繁體中文 (Traditional Chinese)",
        "en" => "English",
        "ja" => "日本語 (Japanese)",
        "ko" => "한국어 (Korean)",
        "fr" => "Français (French)",
        "de" => "Deutsch (German)",
        "es" => "Español (Spanish)",
        "pt" => "Português (Portuguese)",
        "ru" => "Русский (Russian)",
        "it" => "Italiano (Italian)",
        "nl" => "Nederlands (Dutch)",
        "pl" => "Polski (Polish)",
        "ar" => "العربية (Arabic)",
        "uk" => "Українська (Ukrainian)",
        "id" => "Bahasa Indonesia",
        "ca" => "Català (Catalan)",
        _ => "简体中文",
    }
}

fn compute_cache_key(
    provider: &str,
    model_or_variant: &str,
    target_lang: &str,
    segments: &[String],
) -> String {
    let seg_json = serde_json::to_string(segments).unwrap_or_default();
    let payload = format!("{provider}\n{model_or_variant}\n{target_lang}\n{seg_json}");
    format!("tr:{:x}", Sha256::digest(payload.as_bytes()))
}

pub(crate) fn parse_google_t_response(
    raw: &str,
    expected_len: usize,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("解析 Google 翻译响应失败: {e}"))?;

    if let Some(s) = val.as_str() {
        if expected_len == 1 {
            return Ok((vec![Some(s.to_string())], None));
        }
    }

    let arr = val
        .as_array()
        .ok_or_else(|| "Google 翻译返回格式异常".to_string())?;

    let mut translations = Vec::with_capacity(expected_len);
    let mut detected: Option<String> = None;

    for item in arr {
        match item {
            Value::String(s) => translations.push(Some(s.clone())),
            Value::Array(pair) => {
                let text = pair.first().and_then(|v| v.as_str()).map(|s| s.to_string());
                if detected.is_none() {
                    detected = pair
                        .get(1)
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string());
                }
                translations.push(text);
            }
            _ => translations.push(None),
        }
    }

    if translations.len() != expected_len {
        return Err(format!(
            "Google 翻译返回段数不一致（期望 {expected_len}，收到 {}）",
            translations.len()
        ));
    }

    Ok((translations, detected))
}

fn parse_google_single_response(raw: &str) -> Result<(String, Option<String>), String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("解析 Google 备用响应失败: {e}"))?;
    let outer = val
        .as_array()
        .ok_or_else(|| "Google 备用响应格式异常".to_string())?;
    let mut joined = String::new();
    if let Some(sentences) = outer.first().and_then(|v| v.as_array()) {
        for s in sentences {
            if let Some(part) = s.as_array().and_then(|a| a.first()).and_then(|v| v.as_str()) {
                joined.push_str(part);
            }
        }
    }
    let detected = outer
        .get(2)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    if joined.is_empty() {
        return Err("Google 备用接口返回空内容".into());
    }
    Ok((joined, detected))
}

async fn translate_google(
    segments: &[String],
    target_lang: &str,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    // The shared client keeps its connection between batches; each request keeps the
    // 20 second limit the per-call client used to carry.
    let client = crate::http::following()?;
    let limit = Duration::from_secs(20);
    let tl = google_target_code(target_lang);

    let url = format!(
        "https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl={tl}"
    );
    let form: Vec<(&str, &str)> = segments.iter().map(|s| ("q", s.as_str())).collect();

    let resp = client
        .post(&url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .form(&form)
        .timeout(limit)
        .send()
        .await;

    if let Ok(r) = resp {
        if r.status().is_success() {
            if let Ok(text) = r.text().await {
                if let Ok(parsed) = parse_google_t_response(&text, segments.len()) {
                    return Ok(parsed);
                }
            }
        }
    }

    // Fallback to translate_a/single per segment when /translate_a/t rejects batch or format
    let mut translations = Vec::with_capacity(segments.len());
    let mut detected = None;
    for seg in segments {
        let single_res = client
            .get("https://translate.googleapis.com/translate_a/single")
            .query(&[
                ("client", "gtx"),
                ("sl", "auto"),
                ("tl", tl),
                ("dt", "t"),
                ("q", seg.as_str()),
            ])
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .timeout(limit)
            .send()
            .await;
        match single_res {
            Ok(r) if r.status().is_success() => {
                let text = r.text().await.unwrap_or_default();
                match parse_google_single_response(&text) {
                    Ok((tr, src)) => {
                        if detected.is_none() {
                            detected = src;
                        }
                        translations.push(Some(tr));
                    }
                    Err(_) => translations.push(None),
                }
            }
            _ => translations.push(None),
        }
    }

    if translations.iter().all(|t| t.is_none()) {
        return Err("无法连接 Google 翻译服务，请检查网络或在「设置 → 翻译」切换为 AI / DeepL 等引擎".into());
    }

    Ok((translations, detected))
}

async fn translate_deepl(
    cfg: &TranslationConfig,
    api_key_override: Option<&str>,
    segments: &[String],
    target_lang: &str,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    let api_key = api_key_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| load_translation_api_key("deepl"))
        .ok_or_else(|| "请先在「设置 → 翻译」中填写 DeepL API Key".to_string())?;

    let endpoint = if !cfg.deepl_endpoint.trim().is_empty() {
        ai_endpoint(&cfg.deepl_endpoint)?;
        cfg.deepl_endpoint.trim().to_string()
    } else if api_key.ends_with(":fx") {
        "https://api-free.deepl.com/v2/translate".to_string()
    } else {
        "https://api.deepl.com/v2/translate".to_string()
    };

    let client = crate::http::following()?;

    let body = json!({
        "text": segments,
        "target_lang": deepl_target_code(target_lang),
        "tag_handling": "html",
    });

    let resp = client
        .post(&endpoint)
        .header(reqwest::header::AUTHORIZATION, format!("DeepL-Auth-Key {api_key}"))
        .json(&body)
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .map_err(|e| format!("无法连接 DeepL: {e}"))?;

    let status = resp.status();
    let raw = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "DeepL 接口返回错误 ({status}): {}",
            raw.chars().take(240).collect::<String>()
        ));
    }

    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("解析 DeepL 响应失败: {e}"))?;
    let items = v
        .get("translations")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "DeepL 响应缺少 translations 字段".to_string())?;

    let mut detected = None;
    let mut out = Vec::with_capacity(segments.len());
    for item in items {
        if detected.is_none() {
            detected = item
                .get("detected_source_language")
                .and_then(|s| s.as_str())
                .map(|s| s.to_ascii_lowercase());
        }
        out.push(item.get("text").and_then(|s| s.as_str()).map(|s| s.to_string()));
    }
    while out.len() < segments.len() {
        out.push(None);
    }
    Ok((out, detected))
}

async fn translate_microsoft(
    cfg: &TranslationConfig,
    api_key_override: Option<&str>,
    segments: &[String],
    target_lang: &str,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    let api_key = api_key_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| load_translation_api_key("microsoft"))
        .ok_or_else(|| "请先在「设置 → 翻译」中填写微软翻译 Subscription Key".to_string())?;

    let client = crate::http::following()?;

    let mut req = client
        .post("https://api.cognitive.microsofttranslator.com/translate")
        .timeout(Duration::from_secs(25))
        .query(&[
            ("api-version", "3.0"),
            ("to", microsoft_target_code(target_lang)),
            ("textType", "html"),
        ])
        .header("Ocp-Apim-Subscription-Key", api_key);

    let region = cfg.microsoft_region.trim();
    if !region.is_empty() && !region.eq_ignore_ascii_case("global") {
        req = req.header("Ocp-Apim-Subscription-Region", region);
    }

    let payload: Vec<Value> = segments.iter().map(|s| json!({ "Text": s })).collect();
    let resp = req
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("无法连接微软翻译: {e}"))?;

    let status = resp.status();
    let raw = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "微软翻译接口返回错误 ({status}): {}",
            raw.chars().take(240).collect::<String>()
        ));
    }

    let arr: Vec<Value> =
        serde_json::from_str(&raw).map_err(|e| format!("解析微软翻译响应失败: {e}"))?;
    let mut detected = None;
    let mut out = Vec::with_capacity(segments.len());
    for item in arr {
        if detected.is_none() {
            detected = item
                .get("detectedLanguage")
                .and_then(|d| d.get("language"))
                .and_then(|l| l.as_str())
                .map(|s| s.to_string());
        }
        let text = item
            .get("translations")
            .and_then(|t| t.as_array())
            .and_then(|t| t.first())
            .and_then(|t| t.get("text"))
            .and_then(|s| s.as_str())
            .map(|s| s.to_string());
        out.push(text);
    }
    while out.len() < segments.len() {
        out.push(None);
    }
    Ok((out, detected))
}

async fn translate_llm(
    base_url: &str,
    api_key: Option<&str>,
    model: &str,
    segments: &[String],
    target_lang: &str,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    let target_name = target_language_prompt_name(target_lang);
    let system_prompt = format!(
        r#"你是 Waft 的专业邮件翻译引擎。请将输入的 segments 数组逐项精准、地道地翻译为 {target_name}。

严格规则：
1. 返回的 JSON 中 "translations" 数组长度必须与输入 segments 完全一致，且顺序一一对应。
2. 每个片段中带编号 `i` 的 HTML 占位标签（例如 `<a i="0">...</a>`、`<b i="1">...</b>`、`<i i="2">...</i>`、`<span i="3">...</span>`、`<br i="4">`、`<img i="5">`）必须原封不动保留标签名与 `i` 属性编号，只翻译标签包裹的文本，绝不可改写属性或丢弃 `<img i="...">` / `<br i="...">`。
3. 专有名词、品牌名、人名、邮箱、URL、代码、金额与验证码保留原貌或按习惯准确表达。
4. 如果某一段已经是目标语言或无需翻译，请原样保留该段（含占位标签）。
5. 仅返回严格 JSON（不要 markdown 代码块）：
{{
  "detectedLanguage": "检测到的主要源语言代码，如 en / ja / zh",
  "translations": ["对应第0段译文", "对应第1段译文"]
}}"#
    );

    let payload = json!({
        "targetLanguage": target_lang,
        "segments": segments,
    });

    let raw = chat_completion(
        base_url,
        api_key,
        model,
        &system_prompt,
        &serde_json::to_string(&payload).unwrap_or_default(),
        true,
    )
    .await?;

    let v = parse_json_value(&raw)?;
    let arr = v
        .get("translations")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "AI 翻译未返回 translations 数组".to_string())?;

    if arr.len() != segments.len() {
        return Err(format!(
            "AI 翻译返回段数不匹配（期望 {}，收到 {}）",
            segments.len(),
            arr.len()
        ));
    }

    let detected = v
        .get("detectedLanguage")
        .and_then(|s| s.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string());

    let out = arr
        .iter()
        .map(|item| item.as_str().map(|s| s.to_string()))
        .collect();
    Ok((out, detected))
}

async fn run_engine(
    cfg: &TranslationConfig,
    ai_cfg: &AiConfig,
    api_key_override: Option<&str>,
    segments: &[String],
    target_lang: &str,
) -> Result<(Vec<Option<String>>, Option<String>), String> {
    match cfg.provider.as_str() {
        "ai" => {
            let key = load_ai_api_key(&ai_cfg.provider_preset, &ai_cfg.base_url);
            let is_local = local_ai(&ai_cfg.base_url);
            if !ai_cfg.enabled || (key.is_none() && !is_local) {
                return Err("请先在「设置 → AI 与安全」中启用 AI 助手并配置 API Key".into());
            }
            translate_llm(
                &ai_cfg.base_url,
                key.as_deref(),
                &ai_cfg.model,
                segments,
                target_lang,
            )
            .await
        }
        "custom_llm" => {
            if cfg.custom_base_url.trim().is_empty() || cfg.custom_model.trim().is_empty() {
                return Err("请先在「设置 → 翻译」中填写自定义 AI 翻译的 Base URL 与模型名称".into());
            }
            ai_endpoint(&cfg.custom_base_url)?;
            let key = api_key_override
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or_else(|| load_translation_api_key("custom_llm"));
            if key.is_none() && !local_ai(&cfg.custom_base_url) {
                return Err("请先在「设置 → 翻译」中填写自定义 AI 翻译的 API Key".into());
            }
            translate_llm(
                &cfg.custom_base_url,
                key.as_deref(),
                &cfg.custom_model,
                segments,
                target_lang,
            )
            .await
        }
        "deepl" => translate_deepl(cfg, api_key_override, segments, target_lang).await,
        "microsoft" => translate_microsoft(cfg, api_key_override, segments, target_lang).await,
        _ => translate_google(segments, target_lang).await,
    }
}

pub async fn translate_batch(
    cfg: &TranslationConfig,
    ai_cfg: &AiConfig,
    db: &Database,
    req: &TranslateSegmentsRequest,
) -> Result<TranslateSegmentsResponse, String> {
    let ui_language = db.get_settings().map(|s| s.language).unwrap_or_default();
    let target_lang = effective_translation_target(
        if req.target_lang.trim().is_empty() {
            &cfg.target_language
        } else {
            &req.target_lang
        },
        &ui_language,
    );
    let target_lang = target_lang.as_str();
    let provider_label = provider_display_name(&cfg.provider).to_string();

    if req.segments.is_empty() {
        return Ok(TranslateSegmentsResponse {
            translations: vec![],
            detected_language: None,
            provider: cfg.provider.clone(),
            provider_label,
            from_cache: false,
        });
    }

    let model_variant = match cfg.provider.as_str() {
        "ai" => ai_cfg.model.as_str(),
        "custom_llm" => cfg.custom_model.as_str(),
        _ => "",
    };
    let cache_key = compute_cache_key(&cfg.provider, model_variant, target_lang, &req.segments);

    if !req.force_refresh {
        if let Ok(Some((cached, source_lang))) = db.get_translation_cache(&cache_key) {
            if cached.len() == req.segments.len() {
                return Ok(TranslateSegmentsResponse {
                    translations: cached,
                    detected_language: source_lang,
                    provider: cfg.provider.clone(),
                    provider_label,
                    from_cache: true,
                });
            }
        }
    }

    let (translations, detected_language) =
        run_engine(cfg, ai_cfg, None, &req.segments, target_lang).await?;

    if translations.iter().any(|t| t.is_some()) {
        let _ = db.put_translation_cache(
            &cache_key,
            &req.message_id,
            target_lang,
            &cfg.provider,
            detected_language.as_deref(),
            &translations,
        );
    }

    Ok(TranslateSegmentsResponse {
        translations,
        detected_language,
        provider: cfg.provider.clone(),
        provider_label,
        from_cache: false,
    })
}

pub async fn test_translation_engine(
    cfg: &TranslationConfig,
    ai_cfg: &AiConfig,
    api_key_override: Option<&str>,
) -> TranslationTestResult {
    let started = Instant::now();
    let sample = vec!["Hello, your monthly invoice is ready to review.".to_string()];
    match run_engine(cfg, ai_cfg, api_key_override, &sample, &cfg.target_language).await {
        Ok((translations, detected)) => {
            let sample_out = translations
                .into_iter()
                .next()
                .flatten()
                .unwrap_or_default();
            if sample_out.trim().is_empty() {
                TranslationTestResult {
                    ok: false,
                    translated_sample: String::new(),
                    detected_language: detected,
                    message: "翻译服务返回空文本".into(),
                    latency_ms: started.elapsed().as_millis() as u64,
                }
            } else {
                TranslationTestResult {
                    ok: true,
                    translated_sample: sample_out,
                    detected_language: detected,
                    message: format!("{} 连接成功", provider_display_name(&cfg.provider)),
                    latency_ms: started.elapsed().as_millis() as u64,
                }
            }
        }
        Err(err) => TranslationTestResult {
            ok: false,
            translated_sample: String::new(),
            detected_language: None,
            message: err,
            latency_ms: started.elapsed().as_millis() as u64,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_google_nested_and_flat_arrays() {
        let nested = r#"[["你好世界","en"],["第二段","en"]]"#;
        let (rows, lang) = parse_google_t_response(nested, 2).expect("nested");
        assert_eq!(rows, vec![Some("你好世界".into()), Some("第二段".into())]);
        assert_eq!(lang.as_deref(), Some("en"));

        let flat = r#"["你好世界","第二段"]"#;
        let (rows2, lang2) = parse_google_t_response(flat, 2).expect("flat");
        assert_eq!(rows2, vec![Some("你好世界".into()), Some("第二段".into())]);
        assert_eq!(lang2, None);

        let single = r#""你好""#;
        let (rows3, _) = parse_google_t_response(single, 1).expect("single");
        assert_eq!(rows3, vec![Some("你好".into())]);
    }

    #[test]
    fn maps_deepl_and_microsoft_language_codes() {
        assert_eq!(deepl_target_code("zh-CN"), "ZH-HANS");
        assert_eq!(deepl_target_code("zh-TW"), "ZH-HANT");
        assert_eq!(deepl_target_code("en"), "EN-US");
        assert_eq!(deepl_target_code("ja"), "JA");

        assert_eq!(microsoft_target_code("zh-CN"), "zh-Hans");
        assert_eq!(microsoft_target_code("zh-TW"), "zh-Hant");
        assert_eq!(microsoft_target_code("ja"), "ja");
    }

    #[test]
    fn sqlite_translation_cache_roundtrip_and_clear() {
        let db = Database::open_in_memory().expect("open");
        let segs = vec!["Hello <a i=\"0\">World</a>".to_string()];
        let key = compute_cache_key("google", "", "zh-CN", &segs);

        assert!(db.get_translation_cache(&key).expect("miss").is_none());

        let tr = vec![Some("你好 <a i=\"0\">世界</a>".to_string())];
        db.put_translation_cache(&key, "m1", "zh-CN", "google", Some("en"), &tr)
            .expect("put");

        let hit = db
            .get_translation_cache(&key)
            .expect("get")
            .expect("expected hit");
        assert_eq!(hit.0, tr);
        assert_eq!(hit.1.as_deref(), Some("en"));

        let removed = db.clear_translation_cache().expect("clear");
        assert_eq!(removed, 1);
        assert!(db.get_translation_cache(&key).expect("after clear").is_none());
    }
}
