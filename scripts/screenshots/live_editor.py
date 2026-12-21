"""Mount the card or badge editor inside a real Home Assistant page (in its own tree, so context-fed pickers such as the device selector work) and shoot it, folded and with every panel unfolded.
Usage: live_editor.py <card|badge> <config json> <out prefix>. Needs HASS_TOKEN (see Auth) and a dashboard with the card loaded, VIEW (default sauna-test/layouts). Every service call is held back; nothing is saved to Home Assistant."""
import json,sys
import os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import capture_states as cs
from playwright.sync_api import sync_playwright
kind,cfg,out=sys.argv[1],json.loads(sys.argv[2]),sys.argv[3]
BLOCK="""(()=>{const o=WebSocket.prototype.send;WebSocket.prototype.send=function(d){if(String(d).includes('call_service'))return;return o.call(this,d)}})()"""
MOUNT="""async ([kind,cfg])=>{const ha=document.querySelector('home-assistant');const tag=kind==='card'?'sauna-card':'sauna-badge';
 await customElements.whenDefined(tag);const el=await customElements.get(tag).getConfigElement();
 const box=document.createElement('div');box.id='edbox';box.style.cssText='position:fixed;inset:0;z-index:9999;overflow:auto;background:var(--card-background-color,#fff);padding:24px;width:520px';
 (ha.shadowRoot||document.body).appendChild(box);el.hass=ha.hass;el.setConfig({type:'custom:'+tag,...cfg});box.appendChild(el);
 el.addEventListener('config-changed',e=>{window.__last=e.detail.config});await new Promise(r=>setTimeout(r,2500));return el.tagName}"""
UNFOLD="""()=>{const walk=(n,acc)=>{if(!n)return acc;if(n.tagName==='HA-EXPANSION-PANEL')acc.push(n);(n.shadowRoot?[...n.shadowRoot.children]:[]).concat([...n.children]).forEach(c=>walk(c,acc));return acc};
 const ps=walk((document.querySelector('home-assistant').shadowRoot||document).getElementById('edbox'),[]);ps.forEach(p=>{p.expanded=true});return ps.length}"""
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={"width":600,"height":5000}); c.add_init_script(cs.tokens_init(False)); c.add_init_script(BLOCK)
    pg=c.new_page(); errs=[]; pg.on("console",lambda m: errs.append(m.text[:200]) if m.type=="error" and "card-mod" not in m.text else None)
    pg.goto(cs.URL+"/"+os.environ.get("VIEW","sauna-test/layouts")); pg.locator("sauna-card").first.wait_for(timeout=60000)
    print("mounted",pg.evaluate(MOUNT,[kind,cfg]))
    h=pg.evaluate("(document.querySelector('home-assistant').shadowRoot||document).getElementById('edbox').scrollHeight"); pg.set_viewport_size({"width":600,"height":min(h+60,6000)})
    pg.locator("home-assistant").locator("#edbox").screenshot(path=out+"_folded.png")
    print("panels",pg.evaluate(UNFOLD)); pg.wait_for_timeout(1500)
    h=pg.evaluate("(document.querySelector('home-assistant').shadowRoot||document).getElementById('edbox').scrollHeight"); pg.set_viewport_size({"width":600,"height":min(h+60,16000)})
    pg.locator("home-assistant").locator("#edbox").screenshot(path=out+"_unfolded.png")
    print("saved by opening:",pg.evaluate("window.__last||null")); print("errors:",errs[:5]); b.close()
