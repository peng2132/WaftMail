use super::{
    private_directory, response, socket_path, Failure, Request, RequestFrame, MAX_DRAFT_BYTES,
    MAX_RESPONSE_BYTES, VERSION,
};
use serde_json::Value;
use std::{
    ffi::OsStr,
    io::{self, IsTerminal, Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    time::Duration,
};

const HELP: &str = "\
Usage: Waft agent <command>

  accounts
  list [--unread] [--limit N] [--before CURSOR]
  search QUERY [--unread] [--limit N]
  read MESSAGE_ID [--offset N]
  draft reply MESSAGE_ID < BODY.txt
  draft show DRAFT_ID
  draft update DRAFT_ID --revision REVISION < BODY.txt
  draft open DRAFT_ID

Responses are JSON by default. Pass --json explicitly at the end if desired.
List reads the Inbox. Search uses Waft's local mail index.
Draft text is UTF-8 on stdin. Review and send drafts in Waft.
";

pub(crate) fn run_if_requested(identifier: &str) -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new("agent")) {
        return None;
    }
    let args = args
        .map(|arg| arg.into_string().map_err(|_| Failure::invalid()))
        .collect::<Result<Vec<_>, _>>();
    let result = args.and_then(|mut args| {
        if args.len() > 1 && args.last().is_some_and(|arg| arg == "--json") {
            args.pop();
        }
        if args.is_empty() || matches!(args.as_slice(), [arg] if arg == "--help" || arg == "-h") {
            return Ok(None);
        }
        let stdin = io::stdin();
        let mut input = (!stdin.is_terminal()).then(|| stdin.lock());
        let request = parse(&args, input.as_mut().map(|reader| reader as &mut dyn Read))?;
        request.validate()?;
        call(identifier, request).map(Some)
    });
    let (value, exit) = match result {
        Ok(None) => return Some(i32::from(io::stdout().write_all(HELP.as_bytes()).is_err())),
        Ok(Some(value)) => {
            let code = i32::from(value["ok"].as_bool() != Some(true));
            (value, code)
        }
        Err(error) => {
            let code = if error.code == "invalid_request" {
                2
            } else {
                1
            };
            (response(Err(error)), code)
        }
    };
    let mut out = io::stdout().lock();
    if serde_json::to_writer(&mut out, &value).is_err() || out.write_all(b"\n").is_err() {
        return Some(1);
    }
    Some(exit)
}

pub(super) fn parse(args: &[String], input: Option<&mut dyn Read>) -> Result<Request, Failure> {
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["accounts"] => Ok(Request::Accounts),
        ["list", options @ ..] => {
            let (limit, unread, before) = list_options(options, true)?;
            Ok(Request::List {
                limit,
                unread,
                before,
            })
        }
        ["search", query, options @ ..] => {
            let (limit, unread, _) = list_options(options, false)?;
            Ok(Request::Search {
                query: (*query).into(),
                limit,
                unread,
            })
        }
        ["read", id] => Ok(Request::Read {
            message_id: (*id).into(),
            offset: 0,
        }),
        ["read", id, "--offset", offset] => Ok(Request::Read {
            message_id: (*id).into(),
            offset: offset.parse().map_err(|_| Failure::invalid())?,
        }),
        ["draft", "reply", id] => Ok(Request::DraftReply {
            message_id: (*id).into(),
            body: draft_text(input)?,
        }),
        ["draft", "show", id] => Ok(Request::DraftShow {
            draft_id: (*id).into(),
        }),
        ["draft", "update", id, "--revision", revision] => Ok(Request::DraftUpdate {
            draft_id: (*id).into(),
            revision: (*revision).into(),
            body: draft_text(input)?,
        }),
        ["draft", "open", id] => Ok(Request::DraftOpen {
            draft_id: (*id).into(),
        }),
        _ => Err(Failure::invalid()),
    }
}

fn list_options(
    options: &[&str],
    allow_cursor: bool,
) -> Result<(u32, bool, Option<String>), Failure> {
    let mut limit = None;
    let mut unread = false;
    let mut before = None;
    let mut options = options.iter().copied();
    while let Some(option) = options.next() {
        match option {
            "--limit" if limit.is_none() => {
                let value = options.next().ok_or(Failure::invalid())?;
                limit = Some(value.parse().map_err(|_| Failure::invalid())?);
            }
            "--unread" if !unread => unread = true,
            "--before" if allow_cursor && before.is_none() => {
                before = Some(options.next().ok_or(Failure::invalid())?.to_owned());
            }
            _ => return Err(Failure::invalid()),
        }
    }
    Ok((limit.unwrap_or(20), unread, before))
}

fn draft_text(input: Option<&mut dyn Read>) -> Result<String, Failure> {
    let mut text = String::new();
    let failure = || {
        Failure::new(
            "invalid_request",
            "Pass non-empty UTF-8 draft text (up to 64 KiB) on stdin.",
        )
    };
    input
        .ok_or_else(failure)?
        .take(MAX_DRAFT_BYTES as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|_| failure())?;
    if text.len() > MAX_DRAFT_BYTES || text.trim().is_empty() {
        return Err(failure());
    }
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

fn call(identifier: &str, request: Request) -> Result<Value, Failure> {
    let stopped = || {
        Failure::new(
            "unavailable",
            "Start Waft and enable Agent Access in settings.",
        )
    };
    let interrupted = || {
        Failure::new(
            "transport_error",
            "The request was interrupted. Check the draft in Waft before retrying a write.",
        )
    };
    let data = std::env::home_dir()
        .ok_or_else(stopped)?
        .join("Library/Application Support")
        .join(identifier);
    let path = socket_path(&data);
    private_directory(path.parent().ok_or_else(stopped)?).map_err(|_| stopped())?;
    let mut stream = UnixStream::connect(path).map_err(|_| stopped())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .map_err(|_| interrupted())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(4)))
        .map_err(|_| interrupted())?;
    serde_json::to_writer(
        &mut stream,
        &RequestFrame {
            version: VERSION,
            request,
        },
    )
    .map_err(|_| interrupted())?;
    stream
        .shutdown(Shutdown::Write)
        .map_err(|_| interrupted())?;
    let mut buffer = Vec::new();
    stream
        .take(MAX_RESPONSE_BYTES as u64 + 1)
        .read_to_end(&mut buffer)
        .map_err(|_| interrupted())?;
    if buffer.len() > MAX_RESPONSE_BYTES {
        return Err(Failure::new(
            "response_too_large",
            "Use a smaller list limit or a more specific search.",
        ));
    }
    let result: Value = serde_json::from_slice(&buffer).map_err(|_| interrupted())?;
    if result["apiVersion"] != VERSION || !result["ok"].is_boolean() {
        return Err(interrupted());
    }
    Ok(result)
}
