/// <reference lib="dom" />
import {Platform} from "react-native";
import {createPlaybackGate} from "./playback-gate";

export interface Devices{mic:string;speaker:string;cues:boolean;quiet:boolean}
export interface MediaStatus{
 input:number|null;output:number|null;state:string;blocked:boolean;
 reconnectUntil?:number;thinking:boolean;deviceLost:boolean;
}
export interface WebVoicePeer{
 readonly offerSdp:string;
 acceptAnswer(sdp:string):Promise<void>;
 setMuted(muted:boolean):void;
 suspend(until:number):void;
 isMuted():boolean;
 interruptSpeech():void;
 resume():Promise<void>;
 changeDevice(patch:Partial<Devices>):Promise<void>;
 close():void;
}
const key="gpt-voice.devices.v1";
export function readDevices():Devices{
 let prefs:Partial<Devices>={};
 try{prefs=JSON.parse(globalThis.localStorage.getItem(key)??"{}")??{}}catch{}
 return {mic:typeof prefs.mic==="string"?prefs.mic:"",speaker:typeof prefs.speaker==="string"?prefs.speaker:"",cues:prefs.cues===true,quiet:prefs.quiet===true};
}
export function saveDevices(prefs:Devices){
 try{globalThis.localStorage.setItem(key,JSON.stringify(prefs))}catch{}
}
export function isWebVoiceSupported(){
 return Platform.OS==="web"&&globalThis.isSecureContext!==false&&
 !!globalThis.navigator?.mediaDevices?.getUserMedia && typeof globalThis.RTCPeerConnection==="function"&&
 typeof globalThis.MediaStream==="function"&&typeof globalThis.Audio==="function";
}
export async function inspectBrowser(){
 if(Platform.OS!=="web")return "Use Paseo desktop or secure web.";
 if(!globalThis.isSecureContext)return "Open Paseo over HTTPS or localhost.";
 if(!isWebVoiceSupported())return "This browser lacks WebRTC or media capture.";
 const permission=await navigator.permissions?.query({name:"microphone" as PermissionName}).catch(()=>null);
 if(permission?.state==="denied")return "Allow microphone access in browser settings.";
 const list=await navigator.mediaDevices.enumerateDevices?.().catch(()=>null);
 if(list && !list.some(d=>d.kind==="audioinput"))return "No visible microphone. Connect a device and check access.";
 return permission?.state==="granted"?"Microphone allowed. Test the input to verify capture.":"Microphone permission untested. Use Test mic to request it.";
}
export async function audioDevices(){
 const list=await globalThis.navigator?.mediaDevices?.enumerateDevices?.().catch(()=>[])??[];
 const choices=(kind:string)=>[{label:"System default",value:""},...list.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=="default").map((d,i)=>({label:d.label||"Device "+(i+1),value:d.deviceId}))];
 return {inputs:choices("audioinput"),outputs:choices("audiooutput"),sink:typeof globalThis.HTMLMediaElement?.prototype.setSinkId==="function"};
}
export async function copyText(text:string){await navigator.clipboard.writeText(text)}
export function onPageExit(close:()=>void){
 if(Platform.OS!=="web"||typeof window==="undefined")return ()=>{};
 window.addEventListener("pagehide",close);
 return ()=>window.removeEventListener("pagehide",close);
}
export function onConnectionChange(suspend:()=>void,resume:()=>void){
 if(Platform.OS!=="web"||typeof window==="undefined")return ()=>{};
 window.addEventListener("offline",suspend);
 window.addEventListener("online",resume);
 document.addEventListener("freeze",suspend);
 document.addEventListener("resume",resume);
 return ()=>{
   window.removeEventListener("offline",suspend);
   window.removeEventListener("online",resume);
   document.removeEventListener("freeze",suspend);
   document.removeEventListener("resume",resume);
 };
}
async function capture(mic:string){
 try{return await navigator.mediaDevices.getUserMedia({video:false,audio:{
   ...(mic?{deviceId:{exact:mic}}:{}),echoCancellation:true,noiseSuppression:true,autoGainControl:true,
 }})}catch(err){
   const code=err instanceof Error?err.name:"";
   if(code==="NotAllowedError")throw new Error("Allow microphone access in your browser and retry.");
   if(code==="NotFoundError"||code==="OverconstrainedError")throw new Error("Microphone missing. Choose another device or system default.");
   throw new Error("Microphone unavailable. Check whether another application is using it.");
 }
}
const release=(stream?:MediaStream)=>stream?.getTracks().forEach(t=>{t.onended=null;t.stop()});
function meter(stream:MediaStream){
 if(typeof globalThis.AudioContext!=="function")return;
 let ctx:AudioContext|undefined;
 try{
   ctx=new AudioContext();
   const analyser=ctx.createAnalyser();
   analyser.fftSize=512;
   const node=ctx.createMediaStreamSource(stream);node.connect(analyser);
   const values=new Uint8Array(analyser.fftSize);
   const source=ctx;
   return {
     level(){
       if(source.state!=="running")return null;
       analyser.getByteTimeDomainData(values);
       let peak=0;for(const sample of values)peak=Math.max(peak,Math.abs(sample-128));
       return Math.round(100*peak/128);
     },
     resume(){void source.resume().catch(()=>{})},
     close(){node.disconnect();void source.close().catch(()=>{})}
   };
 }catch{void ctx?.close().catch(()=>{});return}
}

export async function testMic(mic:string,signal:AbortSignal,level:(value:number|null)=>void){
 const audio=await capture(mic);
 if(signal.aborted){release(audio);return;}
 const input=meter(audio);input?.resume();
 const timer=setInterval(()=>level(input?.level()??null),120);
 const stop=()=>{clearInterval(timer);clearTimeout(max);input?.close();release(audio);signal.removeEventListener("abort",stop);level(null)};
 const max=setTimeout(stop,4000);
 signal.addEventListener("abort",stop,{once:true});
}

export async function playCue(speaker=readDevices().speaker){
 const ctx=new AudioContext() as AudioContext&{setSinkId?:(id:string)=>Promise<void>};
 try{
   if(speaker){
     if(!ctx.setSinkId)throw new Error("This browser cannot test the selected speaker.");
     await ctx.setSinkId(speaker);
   }
   await ctx.resume();
   const tone=ctx.createOscillator(),gain=ctx.createGain();
   tone.connect(gain);gain.connect(ctx.destination);
   tone.frequency.value=590;
   gain.gain.value=0.07;
   gain.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.24);
   tone.start();tone.stop(ctx.currentTime+0.25);
   await new Promise<void>(resolve=>{tone.onended=()=>resolve()});
 }finally{await ctx.close()}
}

export async function createWebVoicePeer(options:{
 signal:AbortSignal;onFailure(message:string):void;initialMuted?:boolean;
 onMedia?(status:MediaStatus):void;onSpeech?(speaking:boolean):void;
}):Promise<WebVoicePeer>{
 if(!isWebVoiceSupported())throw new Error("Use Paseo desktop or an HTTPS browser with WebRTC and microphone support.");
 const {signal,onFailure}=options;
 const prefs=readDevices();
 const peer=new RTCPeerConnection(),audio=new Audio();
 audio.autoplay=true;
 const channel=peer.createDataChannel("oai-events");
 let stream:MediaStream|undefined,remote:MediaStream|undefined;
 let input:ReturnType<typeof meter>,output:ReturnType<typeof meter>,sender:RTCRtpSender|undefined;
 let closed=false,muted=!!options.initialMuted,blocked=false,lost=false,thinking=false;
 let suspended=0,disconnected=0,changing=false;
 const gate=createPlaybackGate(enabled=>{
   audio.muted=!enabled;
   remote?.getAudioTracks().forEach(t=>{t.enabled=enabled});
 });
 const enable=()=>stream?.getAudioTracks().forEach(t=>{t.enabled=!muted&&!lost&&!disconnected&&!suspended&&!closed});
 const status=()=>{
   if(closed)return;
   if(disconnected&&Date.now()>=disconnected){fail("Call interrupted. Start a replacement call when ready.");return}
   options.onMedia?.({input:muted||lost||disconnected||suspended?0:input?.level()??null,
      output:blocked||audio.muted||audio.paused?0:output?.level()??null,
      state:peer.connectionState||"unavailable",blocked,deviceLost:lost,thinking,reconnectUntil:suspended||disconnected||undefined});
 };
 const timer=setInterval(status,150);
 function close(){
   if(closed)return;
   closed=true;signal.removeEventListener("abort",close);clearInterval(timer);
   release(stream);release(remote);input?.close();output?.close();
   channel.onclose=channel.onmessage=null;peer.ontrack=peer.onconnectionstatechange=null;
   channel.close();peer.close();audio.pause();audio.srcObject=null;
 }
 function fail(message:string){if(closed)return;close();onFailure(message)}
 const resume=async()=>{
   if(closed)return;
   input?.resume();output?.resume();
   try{await audio.play();blocked=false}catch{blocked=true}
   status();
 };
 channel.onclose=()=>fail("Voice channel closed. Review the receipt before starting a replacement.");
 channel.onmessage=({data})=>{
   if(closed||typeof data!=="string")return;
   try{
     const msg=JSON.parse(data);
     gate.receiveEvent(msg);
     if(["input_audio_buffer.speech_started","speech_started"].includes(msg.type))options.onSpeech?.(true);
     if(["input_audio_buffer.speech_stopped","speech_stopped"].includes(msg.type))options.onSpeech?.(false);
     if(msg.type==="response.created")thinking=true;
     if(["output_audio.delta","response.audio.delta","response.done","response.cancelled","turn.done"].includes(msg.type))thinking=false;
   }catch{}
 };
 peer.ontrack=event=>{
   if(closed)return;
   remote=event.streams[0]??new MediaStream([event.track]);
   event.track.enabled=gate.isOutputEnabled();audio.srcObject=remote;
   output?.close();output=meter(remote);
   void resume();
 };
 peer.onconnectionstatechange=()=>{
   if(closed)return;
   const state=peer.connectionState;
   if(state==="disconnected"&&!disconnected)disconnected=Date.now()+10000;
   if(state==="connected"&&Date.now()<disconnected)disconnected=0;
   if(state==="failed"||state==="closed"){fail("Connection lost. Review and start a replacement call.");return}
   enable();status();
 };
 const changeDevice=async(patch:Partial<Devices>)=>{
   if(changing||closed)throw new Error("Audio is busy. Try again.");
   changing=true;
   try{
     if(patch.speaker!==undefined&&typeof audio.setSinkId==="function")await audio.setSinkId(patch.speaker);
     if(patch.mic!==undefined){
       const next=await capture(patch.mic);
       try{
         if(closed)throw new Error("Call ended.");
         const track=next.getAudioTracks()[0];track.enabled=false;
         if(sender)await sender.replaceTrack(track);else sender=peer.addTrack(track,next);
         if(closed)throw new Error("Call ended.");
         release(stream);input?.close();stream=next;input=meter(next);
         track.onended=()=>{if(!closed){muted=true;lost=true;enable();status()}};
         lost=false;enable();
       }catch(e){release(next);throw e}
     }
     status();
   }finally{changing=false}
 };
 signal.addEventListener("abort",close,{once:true});
 try{
   if(signal.aborted)throw new Error("Voice start canceled.");
   await changeDevice({mic:prefs.mic,speaker:prefs.speaker});
   if(prefs.cues)void playCue().catch(()=>{});
   await peer.setLocalDescription(await peer.createOffer());
   await new Promise<void>((resolve,reject)=>{
     if(closed)return reject(new Error("Start cancelled."));
     if(peer.iceGatheringState==="complete")return resolve();
     const timeout=setTimeout(done,4000);
     function done(){
       clearTimeout(timeout);peer.removeEventListener("icegatheringstatechange",onState);
       signal.removeEventListener("abort",done);
       if(closed)reject(new Error("Start cancelled."));else resolve();
     }
     function onState(){if(peer.iceGatheringState==="complete")done()}
     peer.addEventListener("icegatheringstatechange",onState);signal.addEventListener("abort",done,{once:true});
   });
   const offerSdp=peer.localDescription?.sdp??"";
   if(!offerSdp.startsWith("v=0"))throw new Error("Could not negotiate audio.");
   return {
     offerSdp,close,resume,changeDevice,
     suspend(until){suspended=until;enable();status()},
     async acceptAnswer(sdp){if(closed)throw new Error("Call ended.");await peer.setRemoteDescription({type:"answer",sdp})},
     setMuted(next){muted=lost||next;enable();status()},isMuted:()=>muted,
     interruptSpeech(){
       gate.interrupt();thinking=false;
       if(channel.readyState==="open")try{channel.send(JSON.stringify({type:"response.cancel"}))}catch{}
     },
   };
 }catch(e){close();throw e}
}
