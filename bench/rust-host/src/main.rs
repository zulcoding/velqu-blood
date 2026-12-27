// Minimal Rust + QuickJS-NG host fixture mirroring velqu-blood routes/handler.
// Pooled: one Runtime+Context per thread, handler compiled once, Function kept
// via Persistent. Memory limit 16 MiB like the BloodJS sandbox.
use rquickjs::{Context, Function, Persistent, Runtime};
use std::cell::RefCell;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Instant;

const HANDLER_JS: &str = r#"
function handleEcho(raw) {
  let data;
  try { data = JSON.parse(raw); } catch (e) { return JSON.stringify({error: "invalid json"}); }
  if (typeof data.name !== "string" || data.name.length === 0) {
    return JSON.stringify({error: "name: required string"});
  }
  if (typeof data.count !== "number" || !isFinite(data.count)) {
    return JSON.stringify({error: "count: required number"});
  }
  return JSON.stringify({name: data.name, count: data.count, doubled: data.count * 2});
}
"#;

struct Engine {
    // Drop order matters: handler/context must drop before the Runtime,
    // else JS_FreeRuntime asserts on a non-empty gc_obj_list.
    handler: Persistent<Function<'static>>,
    ctx: Context,
    _rt: Runtime,
}

fn make_engine() -> Engine {
    let rt = Runtime::new().expect("runtime");
    rt.set_memory_limit(16 * 1024 * 1024);
    let ctx = Context::full(&rt).expect("context");
    let handler = ctx.with(|ctx| {
        ctx.eval::<(), _>(HANDLER_JS).expect("eval handler");
        let f: Function = ctx.globals().get("handleEcho").expect("get handleEcho");
        Persistent::save(&ctx, f)
    });
    Engine { handler, ctx, _rt: rt }
}

impl Engine {
    fn echo(&self, body: &str) -> String {
        self.ctx.with(|ctx| {
            let f = self.handler.clone().restore(&ctx).expect("restore");
            f.call::<_, String>((body,)).unwrap_or_else(|_| "{\"error\":\"handler failed\"}".into())
        })
    }
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

fn echo_pooled(body: &str) -> String {
    ENGINE.with(|e| {
        let mut e = e.borrow_mut();
        if e.is_none() {
            *e = Some(make_engine());
        }
        e.as_ref().unwrap().echo(body)
    })
}

fn respond(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = if status == 200 { "OK" } else { "Bad Request" };
    let _ = write!(
        stream,
        "HTTP/1.1 {} {}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: keep-alive\r\n\r\n{}",
        status,
        reason,
        body.len(),
        body
    );
}

fn handle_conn(stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut stream = stream;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let mut parts = line.split_whitespace();
        let (method, path) = match (parts.next(), parts.next()) {
            (Some(m), Some(p)) => (m.to_string(), p.to_string()),
            _ => return,
        };
        let mut len = 0usize;
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h).unwrap_or(0) == 0 {
                return;
            }
            if h == "\r\n" || h == "\n" {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                if k.trim().eq_ignore_ascii_case("content-length") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
        }
        let mut body = vec![0u8; len];
        if len > 0 && reader.read_exact(&mut body).is_err() {
            return;
        }
        match (method.as_str(), path.as_str()) {
            ("GET", "/health") => {
                respond(&mut stream, 200, "{\"status\":\"ok\",\"service\":\"velqu-blood\"}")
            }
            ("POST", "/echo") => {
                let out = echo_pooled(&String::from_utf8_lossy(&body));
                let status = if out.starts_with("{\"error\"") { 400 } else { 200 };
                respond(&mut stream, status, &out);
            }
            _ => respond(&mut stream, 404, "{\"error\":\"not found\"}"),
        }
    }
}

fn micro() {
    let body = "{\"name\":\"rizky\",\"count\":21}";
    let n = 20_000;
    // Pooled context + compiled handler.
    let eng = make_engine();
    for _ in 0..1_000 {
        std::hint::black_box(eng.echo(body));
    }
    let t = Instant::now();
    for _ in 0..n {
        std::hint::black_box(eng.echo(body));
    }
    println!("rust pooled-context compiled-handler: {} ns/op (n={})", t.elapsed().as_nanos() / n, n);
    // Fresh Runtime+Context+eval per call (per-request sandbox analogue).
    let n2 = 2_000;
    let t = Instant::now();
    for _ in 0..n2 {
        let e = make_engine();
        std::hint::black_box(e.echo(body));
    }
    println!("rust fresh-context+eval per call: {} ns/op (n={})", t.elapsed().as_nanos() / n2, n2);
    // Pooled context but re-eval handler source per call (BloodJS eval_sync analogue).
    let t = Instant::now();
    for _ in 0..n {
        let out = eng.ctx.with(|ctx| {
            ctx.globals().set("__body", body).unwrap();
            ctx.eval::<String, _>(format!("{}\nhandleEcho(globalThis.__body || \"{{}}\");", HANDLER_JS))
                .unwrap_or_default()
        });
        std::hint::black_box(out);
    }
    println!("rust pooled-context re-eval per call: {} ns/op (n={})", t.elapsed().as_nanos() / n, n);
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--micro") {
        micro();
        return;
    }
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(18090);
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind");
    eprintln!("velqu-rust-fixture on {}", port);
    for stream in listener.incoming() {
        if let Ok(s) = stream {
            std::thread::spawn(move || handle_conn(s));
        }
    }
}
