//! WebView inspection on real iPhones: Safari's Web Inspector protocol (WIR) on the phone's `com.apple.webinspector`
//! service, reached through the CoreDevice tunnel (RSD lists the service's port; it speaks lockdown-style plists after
//! an RSDCheckin). Lists inspectable pages (Safari tabs, and app WebViews that are inspectable) and evaluates JavaScript
//! in one through the Web Inspector `Runtime` domain. Needs Settings › Apps › Safari › Advanced › Web Inspector on.
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

type R<T> = Result<T, String>;
const RSD_PORT: u16 = 58783;
const SHIM: &str = "com.apple.webinspector.shim.remote";

/// The service's port on the phone, from Remote Service Discovery over the tunnel. macOS's own tunnel puts RSD on a
/// per-session port (not the usual 58783), so: try the cached port and 58783, else scan the phone's open ports and keep
/// the one whose handshake lists the service. ponytail: a port scan of the tunnel (~1 s); cached per tunnel address.
fn shim_port(ip: IpAddr) -> R<u16> {
    let cache = crate::ios::wda_home().join(format!("rsd-{}", ip.to_string().replace(':', "_")));
    let mut tried = vec![];
    // The phone refuses a new connection for a moment after the previous one closes: retry the cached port before scanning.
    if let Some(p) = std::fs::read_to_string(&cache).ok().and_then(|s| s.trim().parse::<u16>().ok()) {
        tried.push(p);
        for i in 0..3 { if let Ok(port) = rsd_lookup(ip, p) { return Ok(port); } std::thread::sleep(Duration::from_millis(400 * (i + 1))); }
    }
    tried.push(RSD_PORT);
    if let Ok(port) = rsd_lookup(ip, RSD_PORT) { return Ok(port); }
    // Open ports on the phone's tunnel address, in parallel (refused connections return at once).
    let open: Vec<u16> = std::thread::scope(|sc| {
        let hs: Vec<_> = (49152u32..=65535).collect::<Vec<_>>().chunks(1024).map(|c| { let c = c.to_vec(); sc.spawn(move || {
            c.into_iter().filter(|p| TcpStream::connect_timeout(&SocketAddr::new(ip, *p as u16), Duration::from_millis(300)).is_ok()).map(|p| p as u16).collect::<Vec<_>>()
        }) }).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    for p in open.into_iter().filter(|p| !tried.contains(p)) {
        if let Ok(port) = rsd_lookup(ip, p) { let _ = std::fs::write(&cache, p.to_string()); return Ok(port); }
    }
    Err("could not find the iPhone's service directory over the tunnel (is the phone unlocked?)".into())
}

/// RSD handshake on `rsd`; the web inspector's port if this is the directory.
fn rsd_lookup(ip: IpAddr, rsd: u16) -> R<u16> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
    rt.block_on(async {
        tokio::time::timeout(Duration::from_secs(3), async {
            let s = tokio::net::TcpStream::connect(SocketAddr::new(ip, rsd)).await.map_err(|e| format!("RSD: {e}"))?;
            let h = idevice::rsd::RsdHandshake::new(s).await.map_err(|e| format!("RSD handshake: {e:?}"))?;
            h.services.get(SHIM).map(|s| s.port).ok_or_else(|| format!("{SHIM} is not offered by this iPhone"))
        }).await.map_err(|_| "RSD: timed out".to_string())?
    })
}

struct Wir { s: TcpStream, conn: String, partial: Vec<u8> }

impl Wir {
    /// Connect, reusing the inspector's port from last time (it holds for the tunnel's life) and skipping discovery.
    /// A call right after another can be refused for a moment, so retry briefly; rediscover the port if it moved.
    fn open(ip: IpAddr) -> R<Self> {
        let cache = crate::ios::wda_home().join(format!("wir-{}", ip.to_string().replace(':', "_")));
        let cached = std::fs::read_to_string(&cache).ok().and_then(|s| s.trim().parse::<u16>().ok());
        let mut last = String::from("web inspector: not reachable");
        for attempt in 0..4u64 {
            let port = match cached { Some(p) if attempt < 3 => p, _ => { let p = shim_port(ip)?; let _ = std::fs::write(&cache, p.to_string()); p } };
            match Self::connect(ip, port) {
                Ok(w) => { if cached != Some(port) { let _ = std::fs::write(&cache, port.to_string()); } return Ok(w); }
                Err(e) => { last = e; std::thread::sleep(Duration::from_millis(300 * (attempt + 1))); }
            }
        }
        Err(last)
    }

    fn connect(ip: IpAddr, port: u16) -> R<Self> {
        let s = TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_secs(5)).map_err(|e| format!("web inspector: {e}"))?;
        s.set_read_timeout(Some(Duration::from_secs(10))).ok();
        let mut w = Wir { s, conn: uuid(), partial: vec![] };
        w.send_raw(plist::Value::Dictionary(dict(&[("Label", "mobiusagent-driver".into()), ("ProtocolVersion", "2".into()), ("Request", "RSDCheckin".into())])))?;
        for want in ["RSDCheckin", "StartService"] {
            let r = w.read_raw()?;
            if r.as_dictionary().and_then(|d| d.get("Request")).and_then(|v| v.as_string()) != Some(want) { return Err(format!("web inspector: expected {want}")); }
        }
        let conn = w.conn.clone();
        w.send("_rpc_reportIdentifier:", dict(&[("WIRConnectionIdentifierKey", conn.into())]))?;
        Ok(w)
    }

    fn send_raw(&mut self, v: plist::Value) -> R<()> {
        let mut buf = vec![];
        plist::to_writer_xml(&mut buf, &v).map_err(|e| e.to_string())?;
        self.s.write_all(&(buf.len() as u32).to_be_bytes()).and_then(|_| self.s.write_all(&buf)).map_err(|e| format!("web inspector: {e}"))
    }
    fn read_raw(&mut self) -> R<plist::Value> {
        let mut len = [0u8; 4];
        self.s.read_exact(&mut len).map_err(|e| format!("web inspector: {e}"))?;
        let mut buf = vec![0u8; u32::from_be_bytes(len) as usize];
        self.s.read_exact(&mut buf).map_err(|e| format!("web inspector: {e}"))?;
        plist::from_bytes(&buf).map_err(|e| format!("web inspector plist: {e}"))
    }
    fn send(&mut self, selector: &str, arg: plist::Dictionary) -> R<()> {
        self.send_raw(plist::Value::Dictionary(dict(&[("__selector", selector.into()), ("__argument", plist::Value::Dictionary(arg))])))
    }
    /// The next whole message (large ones arrive in WIRPartialMessageKey chunks), as (selector, argument).
    fn recv(&mut self) -> R<(String, plist::Dictionary)> {
        loop {
            let v = self.read_raw()?;
            let d = v.as_dictionary().cloned().unwrap_or_default();
            if let Some(p) = d.get("WIRPartialMessageKey").and_then(|v| v.as_data()) { self.partial.extend_from_slice(p); continue; }
            let d = if let Some(f) = d.get("WIRFinalMessageKey").and_then(|v| v.as_data()) {
                self.partial.extend_from_slice(f);
                let whole: plist::Value = plist::from_bytes(&std::mem::take(&mut self.partial)).map_err(|e| e.to_string())?;
                whole.as_dictionary().cloned().unwrap_or_default()
            } else { d };
            let sel = d.get("__selector").and_then(|v| v.as_string()).unwrap_or("").to_string();
            let arg = d.get("__argument").and_then(|v| v.as_dictionary()).cloned().unwrap_or_default();
            return Ok((sel, arg));
        }
    }
    /// Read until `want` arrives (or the deadline), returning its argument.
    fn wait(&mut self, want: &str, secs: u64) -> R<plist::Dictionary> {
        let until = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < until {
            match self.recv() {
                Ok((s, a)) if s == want => return Ok(a),
                Ok(_) => {}
                Err(e) if e.contains("timed out") || e.contains("Resource temporarily") || e.contains("would block") => break,
                Err(e) => return Err(e),
            }
        }
        Err(format!("web inspector: no {want}"))
    }

    /// Apps with inspectable content: (app id, bundle id, name).
    fn apps(&mut self) -> R<Vec<(String, String, String)>> {
        let a = self.wait("_rpc_reportConnectedApplicationList:", 5)?;
        let mut out = vec![];
        for (k, v) in a.get("WIRApplicationDictionaryKey").and_then(|v| v.as_dictionary()).into_iter().flatten() {
            let d = v.as_dictionary().cloned().unwrap_or_default();
            if d.get("WIRIsApplicationProxyKey").and_then(|v| v.as_boolean()) == Some(true) { continue; }
            let s = |key: &str| d.get(key).and_then(|v| v.as_string()).unwrap_or("").to_string();
            out.push((k.clone(), s("WIRApplicationBundleIdentifierKey"), s("WIRApplicationNameKey")));
        }
        Ok(out)
    }
    /// Pages of one app: (page id, title, url, type).
    fn listing(&mut self, app: &str) -> R<Vec<(u64, String, String, String)>> {
        let conn = self.conn.clone();
        self.send("_rpc_forwardGetListing:", dict(&[("WIRConnectionIdentifierKey", conn.into()), ("WIRApplicationIdentifierKey", app.into())]))?;
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            let (s, a) = self.recv()?;
            if s != "_rpc_applicationSentListing:" || a.get("WIRApplicationIdentifierKey").and_then(|v| v.as_string()) != Some(app) { continue; }
            let mut out = vec![];
            for (_, p) in a.get("WIRListingKey").and_then(|v| v.as_dictionary()).into_iter().flatten() {
                let p = p.as_dictionary().cloned().unwrap_or_default();
                let s = |key: &str| p.get(key).and_then(|v| v.as_string()).unwrap_or("").to_string();
                let id = p.get("WIRPageIdentifierKey").and_then(|v| v.as_unsigned_integer()).unwrap_or(0);
                out.push((id, s("WIRTitleKey"), s("WIRURLKey"), s("WIRTypeKey")));
            }
            return Ok(out);
        }
        Err("web inspector: no listing".into())
    }

    /// Evaluate `expr` in a page and return its value (JSON). Newer iOS wraps page messages in the Target domain.
    fn eval(&mut self, app: &str, page: u64, expr: &str, secs: u64) -> R<Value> {
        let sender = uuid();
        let conn = self.conn.clone();
        let base = |extra: &[(&str, plist::Value)]| {
            let mut d = dict(&[("WIRConnectionIdentifierKey", conn.clone().into()), ("WIRApplicationIdentifierKey", app.into()),
                ("WIRPageIdentifierKey", plist::Value::Integer(page.into())), ("WIRSenderKey", sender.clone().into())]);
            for (k, v) in extra { d.insert((*k).into(), v.clone()); }
            d
        };
        self.send("_rpc_forwardSocketSetup:", base(&[("WIRAutomaticallyPause", false.into()), ("WIRMessageDataTypeChunkSupportedKey", plist::Value::Integer(0.into()))]))?;
        let inner = json!({ "id": 1, "method": "Runtime.evaluate", "params": { "expression": expr, "returnByValue": true, "awaitPromise": true } });
        let mut target: Option<String> = None;
        let mut sent = false;
        let started = Instant::now();
        let until = started + Duration::from_secs(secs);
        while Instant::now() < until {
            // Wait briefly for Target.targetCreated; pages on older iOS take Runtime messages directly.
            if !sent && (target.is_some() || started.elapsed() > Duration::from_millis(1500)) {
                let msg = match &target {
                    Some(t) => json!({ "id": 100, "method": "Target.sendMessageToTarget", "params": { "targetId": t, "message": inner.to_string() } }),
                    None => inner.clone(),
                };
                self.send("_rpc_forwardSocketData:", base(&[("WIRSocketDataKey", plist::Value::Data(msg.to_string().into_bytes()))]))?;
                sent = true;
            }
            let (s, a) = match self.recv() {
                Ok(m) => m,
                Err(e) if !sent && (e.contains("timed out") || e.contains("Resource temporarily")) => continue,
                Err(e) => return Err(e),
            };
            if s != "_rpc_applicationSentData:" { continue; }
            let Some(raw) = a.get("WIRMessageDataKey").and_then(|v| v.as_data()) else { continue };
            let Ok(m) = serde_json::from_slice::<Value>(raw) else { continue };
            if m["method"] == "Target.targetCreated" && target.is_none() { target = m["params"]["targetInfo"]["targetId"].as_str().map(String::from); continue; }
            let reply = if m["method"] == "Target.dispatchMessageFromTarget" { serde_json::from_str::<Value>(m["params"]["message"].as_str().unwrap_or("")).unwrap_or(Value::Null) } else { m };
            if reply["id"] != 1 { continue; }
            // Detach from the page so the phone frees this inspector session (otherwise sessions pile up and it stops answering).
            let _ = self.send("_rpc_forwardDidClose:", base(&[]));
            if reply["result"]["wasThrown"] == true || reply["result"]["exceptionDetails"].is_object() {
                return Err(format!("js: {}", reply["result"]["result"]["description"].as_str().unwrap_or("exception")));
            }
            if let Some(e) = reply["error"]["message"].as_str() { return Err(format!("web inspector: {e}")); }
            return Ok(reply["result"]["result"]["value"].clone());
        }
        Err("web inspector: the page did not answer (is it in the foreground?)".into())
    }
}

fn dict(kv: &[(&str, plist::Value)]) -> plist::Dictionary { kv.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect() }
fn uuid() -> String {
    let mut b = [0u8; 16];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_err() { b = (std::process::id() as u128 ^ std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)).to_be_bytes(); }
    let h: String = b.iter().map(|x| format!("{x:02X}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

const HINT: &str = "Turn on Settings › Apps › Safari › Advanced › Web Inspector on the iPhone. App WebViews show up only if the app makes them inspectable.";

/// `webviews`: every inspectable page on the phone.
pub fn webviews(ip: IpAddr) -> R<Value> {
    let mut w = Wir::open(ip)?;
    let apps = w.apps().map_err(|e| format!("{e}. {HINT}"))?;
    let mut pages = vec![];
    for (app, bundle, name) in apps {
        for (id, title, url, kind) in w.listing(&app).unwrap_or_default() {
            if kind.contains("JavaScript") || kind.contains("ServiceWorker") { continue; }
            pages.push(json!({ "socket": format!("{app}|{id}"), "app": bundle, "app_name": name, "id": id.to_string(), "title": title, "url": url }));
        }
    }
    Ok(json!({ "pages": pages, "hint": if pages.is_empty() { HINT } else { "" } }))
}

/// `webview_eval` / `webview_dom` on a page from `webviews` (socket = "<app id>|<page id>"; omitted = the first page).
pub fn eval(ip: IpAddr, socket: Option<&str>, expr: &str, secs: u64) -> R<Value> {
    let mut w = Wir::open(ip)?;
    let (app, page) = match socket.and_then(|s| s.split_once('|')) {
        Some((a, p)) => (a.to_string(), p.parse::<u64>().map_err(|_| "invalid socket".to_string())?),
        None => {
            let apps = w.apps().map_err(|e| format!("{e}. {HINT}"))?;
            let mut first = None;
            for (app, _, _) in apps { if let Some(p) = w.listing(&app).unwrap_or_default().into_iter().find(|p| !p.3.contains("JavaScript")) { first = Some((app, p.0)); break; } }
            first.ok_or_else(|| format!("no inspectable page. {HINT}"))?
        }
    };
    if socket.is_some() { let _ = w.apps(); }
    let v = w.eval(&app, page, expr, secs)?;
    Ok(json!({ "app": app, "page": page, "value": v }))
}
