//! Connects the way Waft's platform TLS retry does (the system TLS stack, TLS 1.2 or newer,
//! system trust) and prints the server greeting. No account is used.
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio_native_tls::native_tls::{Protocol, TlsConnector};

async fn connect(host: &str, port: u16, name: &str) -> Result<String, String> {
    let tcp = TcpStream::connect((host, port)).await.map_err(|e| e.to_string())?;
    let connector = TlsConnector::builder()
        .min_protocol_version(Some(Protocol::Tlsv12))
        .build()
        .map_err(|e| e.to_string())?;
    let mut stream = tokio_native_tls::TlsConnector::from(connector)
        .connect(name, tcp)
        .await
        .map_err(|e| e.to_string())?;
    let mut greeting = [0u8; 48];
    let read = stream.read(&mut greeting).await.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&greeting[..read]).trim().to_owned())
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut failed = false;
    for (host, port, start) in [("imap.sina.com", 993, "* OK"), ("pop.sina.com", 995, "+OK")] {
        match connect(host, port, host).await {
            Ok(greeting) if greeting.starts_with(start) => println!("PLATFORM_TLS_OK {host}:{port} {greeting}"),
            other => {
                failed = true;
                println!("PLATFORM_TLS_FAILED {host}:{port} {other:?}");
            }
        }
    }
    // The certificate must still be for the name that was asked for.
    match connect("imap.sina.com", 993, "mail.example.com").await {
        Err(reason) => println!("WRONG_NAME_REFUSED {reason}"),
        Ok(_) => {
            failed = true;
            println!("WRONG_NAME_ACCEPTED");
        }
    }
    std::process::exit(i32::from(failed));
}
