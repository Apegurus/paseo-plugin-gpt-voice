import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {homedir} from "node:os";
import {chromium} from "playwright";
import esbuild from "esbuild";
import {boot,bundle,root} from "./bundles.mjs";

const dir=process.env.VOICE_PRODUCTION_TREE||root;
function browserPath(){
 if(process.env.VOICE_CHROMIUM)return process.env.VOICE_CHROMIUM;
 if(process.env.CI)return;
 const cache=join(homedir(),".cache/ms-playwright");
 if(!existsSync(cache))return;
 return readdirSync(cache).filter(d=>d.startsWith("chromium_headless_shell-")).sort().reverse().map(d=>join(cache,d,"chrome-headless-shell-linux64/chrome-headless-shell")).find(existsSync);
}
test("real server entry isolates observers, validates contracts, rejects invalid settings and releases hooks",async()=>{
 const b=await boot(dir);
 const start={agentId:"agent_test_1",offerSdp:"v=0",protocol:2};
 await assert.rejects(b.rpc("voice.start",{...start,protocol:1}));
 const {sessionId,owner}=await b.rpc("voice.start",start);
 const ref={agentId:start.agentId,sessionId};
 b.transport.getCallbacks().onTranscriptDone("user","owner only");
 const observer=await b.rpc("voice.status",{});
 assert.equal(observer.activeSession.recentTranscript.length,0);
 assert.ok(!JSON.stringify(observer).includes(owner));
 for(const name of ["voice.stop","voice.control","voice.cancel-work","voice.history"])await assert.rejects(b.rpc(name,{...ref,owner:"wrong"}));
 b.invalidate();
 await assert.rejects(b.rpc("voice.start",start));
 assert.equal(b.host.sentMessages.length,0);
 b.stop();assert.equal(b.hooks.size,0);
});

test("Chromium runs the client and server entries with synthetic audio and fake signaling",async t=>{
 const b=await boot(dir);
 const browser=await chromium.launch({executablePath:browserPath(),args:["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"]});
 t.after(async()=>{b.stop();await browser.close()});
 const page=await browser.newPage({viewport:{width:390,height:840}});
 page.setDefaultTimeout(4500);
 const errors=[];
 page.on("pageerror",err=>errors.push(err.message));
 page.on("console",msg=>{if(msg.type()==="error")console.error(msg.text().slice(0,200))});
 const subscriptions=new Map();
 await page.exposeFunction("bridge",b.rpc);
 await page.exposeFunction("observe",(input,id)=>{
   const ac=new AbortController();subscriptions.set(id,ac);
   b.subscribe(input,e=>page.evaluate(([k,event])=>window.emit(k,event),[id,e]).catch(()=>{}),ac.signal);
 });
 await page.exposeFunction("release",id=>{subscriptions.get(id)?.abort();subscriptions.delete(id)});
 await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<style>body{margin:0;background:#142637;color:#eef5fb}#root{display:flex;height:100dvh;flex-direction:column}</style><div id="root"></div>'}));
 await page.goto("https://voice.test/");
 await page.evaluate(()=>{
   const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   window.mics=[];
   navigator.mediaDevices.getUserMedia=async opts=>{
     if(window.deny)throw new DOMException("Denied","NotAllowedError");
     const s=await gum(opts);window.mics.push(...s.getTracks());return s;
   };
   window.RTCPeerConnection=class extends EventTarget{
     constructor(){super();window.pc=this;this.connectionState="new";this.iceGatheringState="complete"}
     addTrack(t){this.mic=t;return {replaceTrack:async next=>{this.mic=next}}}
     createDataChannel(){return this.channel={readyState:"open",send:v=>window.packet=JSON.parse(v),close(){}}}
     async createOffer(){return {sdp:"v=0 fake",type:"offer"}}
     async setLocalDescription(d){this.localDescription=d}
     async setRemoteDescription(){
       this.state("connected");
       const track=this.mic.clone();window.speaker=track;
       this.ontrack({streams:[new MediaStream([track])],track});
     }
     state(s){this.connectionState=s;this.onconnectionstatechange?.()}
     close(){this.state("closed")}
   };
   let block=true;
   HTMLMediaElement.prototype.play=async()=>{if(block){block=false;throw new Error("blocked")}};
 });
 const harness=await esbuild.build({entryPoints:[join(root,"tests/browser-host.jsx")],write:false,bundle:true,platform:"browser",define:{"process.env.NODE_ENV":'"production"'}});
 await page.addScriptTag({content:harness.outputFiles[0].text});
 const registered=await page.evaluate(source=>window.install(source),await bundle("client",dir));
 assert.equal(registered.filter(k=>k.startsWith("addKeybinding:")).length,4);
 const render=id=>page.evaluate(id=>window.render(id),id);
 const button=label=>page.getByRole("button",{name:label,exact:true});
 const click=label=>button(label).click();
 const screen=async(name)=>{if(process.env.VOICE_SCREENSHOTS)await page.screenshot({path:join(process.env.VOICE_SCREENSHOTS,name+".png")})};
 await render("addSettingsScreen:gpt-voice");
 await click("Check setup");
 await page.getByText("Codex CLI found.").waitFor();
 await screen("settings");
 await render("addWorkspacePanel:voice");
 await page.evaluate(()=>window.deny=true);
 await click("Start voice");
 await page.getByText(/Allow microphone access in your browser/).waitFor();
 assert.equal(b.transport.getOpenCalls(),0);
 await page.evaluate(()=>window.deny=false);
 await click("Start voice");
 await click("Resume audio");
 await button("Resume audio").waitFor({state:"hidden"});
 await click("Mute");
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),false);
 await click("Interrupt speech");
 assert.equal(await page.evaluate(()=>window.packet.type),"response.cancel");
 assert.equal(await page.evaluate(()=>window.speaker.enabled),false);
 await page.evaluate(()=>window.pc.state("disconnected"));
 await page.getByText(/Reconnecting/).first().waitFor();
 await page.evaluate(()=>window.pc.state("connected"));
 await page.getByText(/Reconnecting/).first().waitFor({state:"hidden"});
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),false);
 await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),false);
 await page.evaluate(()=>window.dispatchEvent(new Event("online")));
 await page.getByText(/Reconnecting/).first().waitFor({state:"hidden"});
 await click("Unmute");
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),true);
 const cb=b.transport.getCallbacks();
 cb.onTranscriptDone("user","Start with the call recovery tests.");
 cb.onTranscriptDone("assistant","I’ll check how the call behaves when audio is blocked.");
 await page.getByText("Start with the call recovery tests.").first().waitFor();
 await screen("voice-panel");
 await click("Open bound chat");
 assert.equal(await page.evaluate(()=>window.destination),"agent_test_1");
 await click("Hang up");
 await page.getByText(/Paseo accepted/).first().waitFor();
 assert.equal(b.host.sentMessages.length,1);
 assert.ok(await page.evaluate(()=>window.mics.every(t=>t.readyState==="ended")));
 await render("addSidebarFooterItem:voice-live");
 await page.getByText("Voice receipt").click();
 await click("Review transcript and sync");
 await button("Pin decision").first().click();
 await button("Unpin decision").first().waitFor();
 await render("addComposerPillItem:gpt-voice-pill");
 await page.getByText("Voice",{exact:true}).click();
 await button("Start voice").waitFor();
 await click("Start voice");await button("Hang up").waitFor();
 await page.evaluate(()=>window.pc.mic.onended());
 await page.getByText(/Microphone removed/).waitFor();
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),false);
 await page.evaluate(()=>window.pc.channel.onclose());
 await button("Start replacement call").waitFor();
 assert.ok(await page.evaluate(()=>window.mics.every(t=>t.readyState==="ended")));
 await click("Start replacement call");
 await button("Unmute").waitFor();
 assert.equal(await page.evaluate(()=>window.pc.mic.enabled),false);
 await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
 assert.ok(await page.evaluate(()=>window.mics.every(t=>t.readyState==="ended")));
 assert.equal(await page.evaluate(()=>window.uninstall()),0);
 assert.deepEqual(errors,[]);
});
