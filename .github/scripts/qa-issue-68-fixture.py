"""Read the reported public endpoints and serve isolated mailbox fixtures for issue 68."""

import base64
from pathlib import Path
import socket
from socketserver import BaseRequestHandler, ThreadingTCPServer
import ssl
import sys
from threading import Thread


def response(peer):
    line = peer.readline(2048)
    if not line:
        raise EOFError("SMTP peer closed without a reply")
    lines = [line]
    while line[3:4] == b"-" and len(lines) < 32:
        line = peer.readline(2048)
        if not line:
            raise EOFError("SMTP peer closed in a multiline reply")
        lines.append(line)
    return b" | ".join(line.rstrip() for line in lines).decode("ascii", "backslashreplace")


def probe(host, port, smtp):
    stage = "DNS"
    try:
        addresses = sorted({entry[4][0] for entry in socket.getaddrinfo(host, port)})
        print(f"{host}:{port} DNS {addresses}", flush=True)
        stage = "TCP connection"
        with socket.create_connection((host, port), timeout=8) as raw:
            print(f"{host}:{port} TCP connected", flush=True)
            stage = "TLS handshake"
            with ssl.create_default_context().wrap_socket(raw, server_hostname=host) as tls, tls.makefile("rb") as peer:
                print(f"{host}:{port} {tls.version()}, public certificate verified", flush=True)
                stage = "greeting"
                if smtp:
                    print(f"{host}:{port} greeting {response(peer)}", flush=True)
                    for stage in ("EHLO [127.0.0.1]", "NOOP", "RSET", "QUIT"):
                        tls.sendall((stage + "\r\n").encode("ascii"))
                        print(f"{host}:{port} {stage} -> {response(peer)}", flush=True)
                else:
                    print(f"{host}:{port} greeting {peer.readline(2048).strip().decode('ascii', 'replace')}", flush=True)
                    stage = "LOGOUT"
                    tls.sendall(b"A001 LOGOUT\r\n")
    except (OSError, EOFError) as error:
        print(f"{host}:{port} {stage}: {type(error).__name__}: {error}", flush=True)


def log(message):
    print(message, flush=True)


class Imap(BaseRequestHandler):
    def handle(self):
        self.request.settimeout(15)
        with self.server.context.wrap_socket(self.request, server_side=True) as tls, tls.makefile("rb") as peer:
            tls.sendall(b"* OK isolated IMAP fixture\r\n")
            for line in peer:
                tag, command, *args = line.strip().split()
                command = command.upper()
                if command == b"LOGIN":
                    if not (args[0].strip(b'"').endswith(b"@example.test") and args[1].strip(b'"') == b"fixture"):
                        tls.sendall(tag + b" NO fixture credential rejected\r\n")
                        return
                    log("IMAP LOGIN OK")
                elif command == b"CAPABILITY":
                    tls.sendall(b"* CAPABILITY IMAP4rev1\r\n")
                elif command == b"LIST":
                    tls.sendall(b'* LIST (\\HasNoChildren) "/" "INBOX"\r\n')
                elif command == b"STATUS":
                    tls.sendall(b'* STATUS "INBOX" (MESSAGES 0 UIDNEXT 1 UIDVALIDITY 1 UNSEEN 0)\r\n')
                elif command in (b"SELECT", b"EXAMINE"):
                    tls.sendall(b"* 0 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1] valid\r\n* OK [UIDNEXT 1] next\r\n")
                elif command == b"UID" and args[0].upper() == b"SEARCH":
                    tls.sendall(b"* SEARCH\r\n")
                elif command == b"LOGOUT":
                    tls.sendall(b"* BYE fixture closing\r\n" + tag + b" OK logout\r\n")
                    return
                elif command == b"APPEND":
                    tls.sendall(tag + b" NO fixture has no Sent folder\r\n")
                    continue
                tls.sendall(tag + b" OK accepted\r\n")


class Smtp(BaseRequestHandler):
    def handle(self):
        self.request.settimeout(15)
        mode = (self.server.directory / "mode").read_text(encoding="ascii").strip()
        with self.server.context.wrap_socket(self.request, server_side=True) as tls, tls.makefile("rb") as peer:
            tls.sendall(b"220 localhost synthetic SMTP\r\n")
            log(f"SMTP {mode} TLS {tls.version()}")
            if peer.readline() != b"EHLO [127.0.0.1]\r\n":
                raise AssertionError("Expected the Waft SMTP greeting")
            tls.sendall(b"250-localhost\r\n250 AUTH PLAIN\r\n")
            log(f"SMTP {mode} EHLO 250")

            auth = peer.readline().strip().split()
            assert len(auth) == 3 and auth[:2] == [b"AUTH", b"PLAIN"], "Expected SMTP AUTH PLAIN"
            _, email, password = base64.b64decode(auth[2]).split(b"\0")
            assert email.endswith(b"@example.test") and password == b"fixture", "Expected local fixture credentials"
            auth_response = {
                "reject-auth": b"535 5.7.8 synthetic authentication rejection",
                "unconfirmed-auth": b"250 2.0.0 command accepted without authentication",
            }.get(mode, b"235 2.7.0 authenticated")
            log(f"SMTP {mode} AUTH {auth_response[:3].decode()}")
            tls.sendall(auth_response + b"\r\n")

            for line in peer:
                command = line.split()[0].upper()
                if command == b"NOOP":
                    status = b"502 5.5.1 NOOP not implemented" if mode == "reject-noop" else b"250 OK"
                    log(f"SMTP {mode} NOOP {status[:3].decode()}")
                    tls.sendall(status + b"\r\n")
                elif command in (b"MAIL", b"RCPT"):
                    assert auth_response.startswith(b"235 ")
                    assert b"@example.test>" in line, "Synthetic delivery must stay local"
                    log(f"SMTP {mode} {command.decode()} 250")
                    tls.sendall(b"250 OK\r\n")
                elif command == b"DATA":
                    tls.sendall(b"354 finish with a dot\r\n")
                    for content in peer:
                        if content == b".\r\n":
                            break
                    else:
                        raise AssertionError("Synthetic DATA was incomplete")
                    log(f"SMTP {mode} DATA 250")
                    tls.sendall(b"250 2.0.0 accepted by fixture\r\n")
                elif command == b"QUIT":
                    if mode == "close-after-quit":
                        log(f"SMTP {mode} QUIT connection closed")
                        return
                    log(f"SMTP {mode} QUIT 221")
                    tls.sendall(b"221 goodbye\r\n")
                    return
                else:
                    raise AssertionError("Unexpected SMTP fixture command")


class LocalServer(ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def serve(directory):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(directory / "leaf.pem", directory / "leaf-key.pem")
    with LocalServer(("127.0.0.1", 993), Imap) as imap, LocalServer(("127.0.0.1", 465), Smtp) as smtp:
        for server in (imap, smtp):
            server.context = context
            server.directory = directory
        Thread(target=imap.serve_forever, daemon=True).start()
        log("Fixture listening on loopback IMAP 993 and SMTP 465")
        smtp.serve_forever()


if __name__ == "__main__":
    if sys.argv[1] == "public":
        probe("imap.eyoumail.net", 993, smtp=False)
        probe("smtp.eyoumail.net", 465, smtp=True)
    else:
        serve(Path(sys.argv[2]))
