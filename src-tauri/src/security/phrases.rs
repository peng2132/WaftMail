use once_cell::sync::Lazy;
use regex::Regex;

fn compile_literals(phrases: &[&str]) -> Regex {
    let mut pattern = String::new();
    for (idx, phrase) in phrases.iter().enumerate() {
        if idx > 0 {
            pattern.push('|');
        }
        pattern.push_str(&regex::escape(phrase));
    }
    Regex::new(&pattern).expect("valid security literal alternation regex")
}

pub(super) static URGENT: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "24小时", "24 小时", "24小時", "24 小時", "永久冻结", "永久凍結", "永久锁定",
        "永久鎖定", "立即验证", "立即驗證", "立即确认", "立即確認", "帐户将被停用", "帳戶將被停用",
        "suspended", "verify immediately", "account will be locked", "account is on hold",
        "urgent action",
        "アカウントが停止", "アカウントを停止", "利用停止", "ロックされます",
        "今すぐ確認", "直ちに確認", "24時間以内", "24 時間以内",
        "compte sera suspendu", "compte suspendu", "compte bloqué", "compte sera bloqué",
        "vérifiez immédiatement", "action urgente", "dans les 24 heures",
        "cuenta se suspenderá", "suspenderemos su cuenta", "cuenta será suspendida", "cuenta bloqueada",
        "cuenta se bloqueará", "verifica de inmediato", "verifique de inmediato", "acción urgente",
        "en un plazo de 24 horas",
    ])
});

pub(super) static CREDENTIALS: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "密码", "密碼", "银行卡", "銀行卡", "信用卡", "验证码", "驗證碼", "安全碼", "安全码",
        "付款方式", "付款資料", "身份证", "身分證",
        "password", "credit card", "billing info", "verification code", "one-time code", "one-time passcode",
        "パスワード", "暗証番号", "認証コード", "確認コード", "クレジットカード", "お支払い情報",
        "mot de passe", "code de vérification", "code de sécurité", "carte bancaire",
        "carte de crédit", "informations de paiement", "coordonnées bancaires",
        "contraseña", "clave de acceso", "código de verificación", "código de seguridad",
        "tarjeta de crédito", "tarjeta bancaria", "datos de pago", "datos bancarios",
    ])
});

pub(super) static FORM_REQUEST: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "请填写以下", "请提供以下", "請填寫以下", "請提供以下",
        "provide the below", "provide the following", "fill in the following", "enter the following",
        "以下の情報を入力", "以下の情報をご入力", "以下の項目を入力", "下記の情報を入力",
        "renseigner les informations suivantes", "renseignez les informations suivantes",
        "saisir les informations suivantes", "saisissez les informations suivantes",
        "fournir les informations suivantes", "fournissez les informations suivantes",
        "completa los siguientes datos", "complete los siguientes datos", "introduce los siguientes datos",
        "introduzca los siguientes datos", "proporciona los siguientes datos", "proporcione los siguientes datos",
    ])
});

pub(super) const CREDENTIAL_FIELDS: &[&str] = &[
    "密码", "密碼", "确认密码", "確認密碼", "验证码", "驗證碼",
    "password", "confirm password", "verification code", "one-time code",
    "パスワード", "パスワードの確認", "暗証番号", "認証コード", "確認コード",
    "mot de passe", "confirmer le mot de passe", "confirmation du mot de passe",
    "code de vérification", "code de sécurité",
    "contraseña", "confirmar contraseña", "clave de acceso", "código de verificación",
    "código de seguridad",
];

pub(super) static PAYMENT_CHANGE: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "请变更收款账户", "请改用新的收款账户", "请将款项汇入新账户",
        "請變更收款帳戶", "請改用新的收款帳戶", "請將款項匯入新帳戶",
        "please use our new bank account", "please update our bank details",
        "新しい振込先口座をご利用", "新しい口座にお振り込み", "振込先口座を変更",
        "utiliser notre nouveau compte bancaire", "utilisez notre nouveau compte bancaire",
        "mettre à jour nos coordonnées bancaires",
        "utiliza nuestra nueva cuenta bancaria", "utilice nuestra nueva cuenta bancaria",
        "actualizar nuestros datos bancarios", "actualice nuestros datos bancarios",
    ])
});

pub(super) static ADVISORY_ACTION: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "请勿回复", "请勿点击", "不要点击", "不要回复", "請勿回覆", "請勿點擊", "不要點擊", "不要回覆",
        "do not click", "do not reply", "never click", "don't click", "don't reply",
        "クリックしない", "返信しない", "リンクを開かない",
        "ne cliquez pas", "ne répondez pas", "n'ouvrez pas les liens",
        "no hagas clic", "no haga clic", "no hagáis clic", "no responda", "no respondas", "no abras los enlaces",
    ])
});

pub(super) static ADVISORY_CONTEXT: Lazy<Regex> = Lazy::new(|| {
    compile_literals(&[
        "以下", "下面", "示例", "範例", "钓鱼", "釣魚", "可疑邮件", "可疑郵件", "安全提醒",
        "example", "quoted", "below", "suspicious", "phishing",
        "フィッシング", "不審なメール", "下記", "メールの例",
        "hameçonnage", "exemple", "ci-dessous", "message suspect", "courriel suspect",
        "ejemplo", "abajo", "correo sospechoso", "mensaje sospechoso", "suplantación",
    ])
});

pub(super) const SENSITIVE_LINKS: &[&str] = &[
    "sign in", "signin", "sign-in", "log in", "login", "account", "password", "billing",
    "payment", "pay", "wallet", "credit card", "bank details", "verify identity",
    "登录", "登入", "付款", "支付", "账单", "帳單", "驗證", "验证", "密码", "密碼", "收款",
    "ログイン", "サインイン", "お支払い", "アカウント", "本人確認", "パスワード", "認証",
    "se connecter", "connexion", "vérifier votre identité", "accéder au compte",
    "mot de passe", "paiement", "payer", "coordonnées bancaires",
    "iniciar sesión", "inicio de sesión", "acceder a tu cuenta", "acceder a su cuenta",
    "verificar tu identidad", "verificar su identidad", "contraseña", "pagar", "pago", "datos bancarios",
];

pub(super) fn matches(text: &str, re: &Regex) -> bool {
    re.is_match(text)
}
