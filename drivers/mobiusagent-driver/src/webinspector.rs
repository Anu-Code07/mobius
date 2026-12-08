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

/// (app id, page id, title, url, type)
type Listing = (String, u64, String, String, String);

/// One Web Inspector connection to a phone. Kept open and reused (like Safari's inspector): opening a fresh one per call
/// makes the phone's webinspectord stop answering after a few quick reconnects.
struct Wir { s: TcpStream, conn: String, partial: Vec<u8>, apps: Option<std::collections::BTreeMap<String, plist::Dictionary>> }

/// One slot per phone, each behind its own lock: a slow inspector on one phone never blocks another.
type Slot = std::sync::Arc<std::sync::Mutex<Option<Wir>>>;
static CONNS: std::sync::Mutex<Option<std::collections::HashMap<IpAddr, Slot>>> = std::sync::Mutex::new(None);

/// Run `f` on this phone's shared connection, opening it if needed; on a broken connection, reopen once and retry.
fn with_conn<T>(ip: IpAddr, f: impl Fn(&mut Wir) -> R<T>) -> R<T> {
    let slot = CONNS.lock().unwrap().get_or_insert_with(Default::default).entry(ip).or_default().clone();
    let mut slot = slot.lock().unwrap();
    // Right after another process's connection closes, the phone ignores a new one for ~10-20 s: back off and retry.
    for attempt in 0..4u64 {
        if slot.is_none() { *slot = Some(Wir::open(ip)?); }
        let w = slot.as_mut().unwrap();
        match f(w) {
            Ok(v) => return Ok(v),
            Err(e) if attempt < 3 && (e.contains("reset") || e.contains("Broken pipe") || e.contains("no _rpc_reportConnectedApplicationList") || e.contains("UnexpectedEof") || e.contains("failed to fill")) => {
                *slot = None;
                std::thread::sleep(Duration::from_secs(2 + 3 * attempt));
            }
            Err(e) => return Err(e),
        }
    }
    Err("web inspector: not reachable".into())
}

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
        // Short reads: every wait has its own deadline, so a message the phone skips costs ~1 s, not 10.
        s.set_read_timeout(Some(Duration::from_millis(800))).ok();
        let mut w = Wir { s, conn: uuid(), partial: vec![], apps: None };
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
            // The phone pushes app changes; keep the current list so later calls don't wait for it.
            match sel.as_str() {
                "_rpc_reportConnectedApplicationList:" => {
                    self.apps = Some(arg.get("WIRApplicationDictionaryKey").and_then(|v| v.as_dictionary()).into_iter().flatten()
                        .filter_map(|(k, v)| v.as_dictionary().map(|d| (k.clone(), d.clone()))).collect());
                }
                "_rpc_applicationConnected:" | "_rpc_applicationUpdated:" => if let Some(id) = arg.get("WIRApplicationIdentifierKey").and_then(|v| v.as_string()) {
                    self.apps.get_or_insert_with(Default::default).insert(id.to_string(), arg.clone());
                },
                "_rpc_applicationDisconnected:" => if let Some(id) = arg.get("WIRApplicationIdentifierKey").and_then(|v| v.as_string()) {
                    if let Some(a) = self.apps.as_mut() { a.remove(id); }
                },
                _ => {}
            }
            return Ok((sel, arg));
        }
    }
    /// One queued message if any arrives within ~50 ms (used to drain pushes between calls).
    fn recv_now(&mut self) -> R<(String, plist::Dictionary)> {
        self.s.set_read_timeout(Some(Duration::from_millis(50))).ok();
        let r = self.recv();
        self.s.set_read_timeout(Some(Duration::from_millis(800))).ok();
        r
    }
    /// Read until `want` arrives (or the deadline), returning its argument.
    fn wait(&mut self, want: &str, secs: f64) -> R<plist::Dictionary> {
        let until = Instant::now() + Duration::from_secs_f64(secs);
        while Instant::now() < until {
            match self.recv() {
                Ok((s, a)) if s == want => return Ok(a),
                Ok(_) => {}
                Err(e) if is_timeout(&e) => {}
                Err(e) => return Err(e),
            }
        }
        Err(format!("web inspector: no {want}"))
    }

    /// Apps with inspectable content: (app id, bundle id, name).
    fn apps(&mut self, secs: f64) -> R<Vec<(String, String, String)>> {
        // Drain anything queued (app changes), then use the tracked list; on a fresh connection wait for the first one.
        while self.recv_now().is_ok() {}
        if self.apps.is_none() { self.wait("_rpc_reportConnectedApplicationList:", secs)?; }
        let mut out = vec![];
        for (k, d) in self.apps.clone().unwrap_or_default() {
            if d.get("WIRIsApplicationProxyKey").and_then(|v| v.as_boolean()) == Some(true) { continue; }
            let s = |key: &str| d.get(key).and_then(|v| v.as_string()).unwrap_or("").to_string();
            out.push((k.clone(), s("WIRApplicationBundleIdentifierKey"), s("WIRApplicationNameKey")));
        }
        Ok(out)
    }
    /// Pages of every app at once: ask them all, then collect answers until each replied or the shared deadline (system
    /// daemons in the list, like lockdownd, never answer). Returns (app id, page id, title, url, type).
    fn listings(&mut self, apps: &[String], secs: f64) -> R<Vec<Listing>> {
        let conn = self.conn.clone();
        for app in apps { self.send("_rpc_forwardGetListing:", dict(&[("WIRConnectionIdentifierKey", conn.clone().into()), ("WIRApplicationIdentifierKey", app.as_str().into())]))?; }
        let mut waiting: std::collections::HashSet<&str> = apps.iter().map(|a| a.as_str()).collect();
        let mut out = vec![];
        let until = Instant::now() + Duration::from_secs_f64(secs);
        while !waiting.is_empty() && Instant::now() < until {
            let (s, a) = match self.recv() { Ok(m) => m, Err(e) if is_timeout(&e) => continue, Err(e) => return Err(e) };
            if s != "_rpc_applicationSentListing:" { continue; }
            let Some(app) = a.get("WIRApplicationIdentifierKey").and_then(|v| v.as_string()) else { continue };
            if !waiting.remove(app) { continue; }
            for (_, p) in a.get("WIRListingKey").and_then(|v| v.as_dictionary()).into_iter().flatten() {
                let p = p.as_dictionary().cloned().unwrap_or_default();
                let s = |key: &str| p.get(key).and_then(|v| v.as_string()).unwrap_or("").to_string();
                let id = p.get("WIRPageIdentifierKey").and_then(|v| v.as_unsigned_integer()).unwrap_or(0);
                out.push((app.to_string(), id, s("WIRTitleKey"), s("WIRURLKey"), s("WIRTypeKey")));
            }
        }
        Ok(out)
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
        let setup = base(&[("WIRAutomaticallyPause", false.into()), ("WIRMessageDataTypeChunkSupportedKey", plist::Value::Integer(0.into()))]);
        self.send("_rpc_forwardSocketSetup:", setup.clone())?;
        let inner = json!({ "id": 1, "method": "Runtime.evaluate", "params": { "expression": expr, "returnByValue": true, "awaitPromise": true } });
        let mut target: Option<String> = None;
        let mut sent_at: Option<Instant> = None;
        let mut tries = 0;
        let started = Instant::now();
        let until = started + Duration::from_secs(secs);
        while Instant::now() < until {
            // Newer iOS announces a target first (Target.targetCreated); older pages take Runtime messages directly.
            if sent_at.is_none() && (target.is_some() || started.elapsed() > Duration::from_millis(600)) {
                let msg = match &target {
                    Some(t) => json!({ "id": 100, "method": "Target.sendMessageToTarget", "params": { "targetId": t, "message": inner.to_string() } }),
                    None => inner.clone(),
                };
                self.send("_rpc_forwardSocketData:", base(&[("WIRSocketDataKey", plist::Value::Data(msg.to_string().into_bytes()))]))?;
                sent_at = Some(Instant::now());
            }
            // The phone sometimes drops the first setup of a fresh connection: no answer in 2.5 s, set up again and resend.
            if sent_at.is_some_and(|t| t.elapsed() > Duration::from_millis(2500)) && tries < 3 {
                tries += 1;
                target = None;
                sent_at = None;
                self.send("_rpc_forwardSocketSetup:", setup.clone())?;
                continue;
            }
            let (s, a) = match self.recv() {
                Ok(m) => m,
                Err(e) if is_timeout(&e) => continue,
                Err(e) => return Err(e),
            };
            if s != "_rpc_applicationSentData:" { continue; }
            let Some(raw) = a.get("WIRMessageDataKey").and_then(|v| v.as_data()) else { continue };
            let Ok(m) = serde_json::from_slice::<Value>(raw) else { continue };
            if m["method"] == "Target.targetCreated" { if target.is_none() { target = m["params"]["targetInfo"]["targetId"].as_str().map(String::from); } continue; }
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

fn is_timeout(e: &str) -> bool { e.contains("timed out") || e.contains("Resource temporarily") || e.contains("would block") }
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
    with_conn(ip, |w| {
        let apps = w.apps(5.0).map_err(|e| format!("{e}. {HINT}"))?;
        let ids: Vec<String> = apps.iter().map(|a| a.0.clone()).collect();
        let mut pages = vec![];
        for (app, id, title, url, kind) in w.listings(&ids, 4.0)? {
            if kind.contains("JavaScript") || kind.contains("ServiceWorker") { continue; }
            let (bundle, name) = apps.iter().find(|a| a.0 == app).map(|a| (a.1.clone(), a.2.clone())).unwrap_or_default();
            pages.push(json!({ "socket": format!("{app}|{id}"), "app": bundle, "app_name": name, "id": id.to_string(), "title": title, "url": url }));
        }
        Ok(json!({ "pages": pages, "hint": if pages.is_empty() { HINT } else { "" } }))
    })
}

/// `webview_eval` / `webview_dom` on a page from `webviews` (socket = "<app id>|<page id>"; omitted = the first page).
pub fn eval(ip: IpAddr, socket: Option<&str>, expr: &str, secs: u64) -> R<Value> {
    with_conn(ip, |w| {
        let (app, page) = match socket.and_then(|s| s.split_once('|')) {
            Some((a, p)) => (a.to_string(), p.parse::<u64>().map_err(|_| "invalid socket".to_string())?),
            None => {
                let ids: Vec<String> = w.apps(5.0).map_err(|e| format!("{e}. {HINT}"))?.into_iter().map(|a| a.0).collect();
                w.listings(&ids, 4.0)?.into_iter().find(|p| !p.4.contains("JavaScript") && !p.4.contains("ServiceWorker")).map(|p| (p.0, p.1))
                    .ok_or_else(|| format!("no inspectable page. {HINT}"))?
            }
        };
        let v = w.eval(&app, page, expr, secs)?;
        Ok(json!({ "app": app, "page": page, "value": v }))
    })
}
