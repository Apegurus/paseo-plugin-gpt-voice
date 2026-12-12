import {LiveAudio} from "./audio";
import {
 useRpc,useSettings,useAgent,useAgents,
 type PluginComposerPillItemProps,type PluginComposerPillPopoverProps,type PluginPopoverProps,
 type PluginSidebarItemProps,type PluginTimelineItemProps,type PluginWorkspacePanelProps,type PluginScreenProps,
} from "@getpaseo/plugin/client";
import {ComposerPill,ScrollView,SidebarRow,Shortcut} from "@getpaseo/plugin/client/ui";
import {useEffect,useState} from "react";
import {Text,View} from "react-native";
import {voiceStartRpc,voiceStopRpc,voiceControlRpc,type VoiceContextSyncData,type VoiceTranscriptEntry} from "../shared/contracts";
import {gptVoiceSettings} from "../shared/settings";
import {useLocalVoiceState,voiceClientStore as store} from "./voice-store";
import {Button,Label,Row,type Theme} from "./controls";
import {CallReview, Summary} from "./review";

type Place={theme:Theme;workspaceId?:string;agentId?:string;compact?:boolean;openScreen:PluginPopoverProps["openScreen"];navigation?:PluginScreenProps["navigation"]};
function VoiceSurface({theme,workspaceId,agentId,compact,openScreen,navigation}:Place){
 const state=useLocalVoiceState();
 const settings=useSettings(gptVoiceSettings);
 const start=useRpc(voiceStartRpc),stop=useRpc(voiceStopRpc),control=useRpc(voiceControlRpc);
 const [tab,setTab]=useState("Transcript");
 const [showHistory,setShowHistory]=useState(false);
 const [switching,setSwitching]=useState(false);
 const [mode,setMode]=useState<"ordinary"|"brainstorm"|"draft">("ordinary");
 const active=state.remoteSession;
 const ref=store.credentials();
 const own=!!active&&ref?.sessionId===active.sessionId;
 const target=useAgent(agentId??"");
 const other=!!agentId && !!active && agentId!==active.agentId;
 const receipt=active?.receipt??(!active?state.receipt:null);
 const targetTitle=target?.title??agentId;
 const currentTitle=active?.agentTitle??active?.agentId;
 const begin=()=>{
   if(!agentId||settings.status!=="ready")return;
   setSwitching(false);
   void store.startForAgent(agentId,start,stop,{workspaceId,mode,autoOpenExplorer:!compact&&settings.values.autoOpenExplorer});
 };
 const go=(id:string)=>navigation?navigation.openAgent({agentId:id}):openScreen({screenId:"voice-home",params:{go:id}});
 const change=(input:{mode?:"ordinary"|"draft"|"brainstorm";concise?:boolean})=>{
   if(ref)void control({...ref,...input}).then(s=>store.setRemoteSession(s)).catch(()=>store.setRemoteError("Could not change mode. Check the owning window."));
 };
 const modes=(value:typeof mode,live:boolean)=><Row>
 {(["ordinary","brainstorm","draft"] as const).map(m=>
 <Button key={m} theme={theme} selected={value===m} label={m==="ordinary"?"Voice":m==="brainstorm"?"Brainstorm":"Draft"} onPress={()=>live?change({mode:m}):setMode(m)}/>)}
 </Row>;
 useEffect(()=>{setTab("Transcript");setShowHistory(false)},[active?.sessionId]);
 return <View style={{flex:1,minHeight:0,gap:10,padding:12,backgroundColor:theme.colors.surface0}}>
 <Label theme={theme} bold>{active?own?currentTitle:"Voice in another window":"GPT Voice"}</Label>
 {state.error&&<Label theme={theme} warn>{state.error}</Label>}
 {active&&<Row><Button theme={theme} label="Open bound chat" onPress={()=>go(active.agentId)}/>
 {workspaceId&&state.pinnedToExplorer&&<Button theme={theme} label="Unpin" onPress={()=>store.unpinExplorer(workspaceId)}/>}</Row>}
 <ScrollView style={{flex:1}} contentContainerStyle={{gap:12,paddingBottom:16}}>
 {!active&&!state.connectingAgentId&&<>
 {!state.supported?<Label theme={theme}>Open Paseo desktop or secure web with microphone access.</Label>:!agentId?
 <Label theme={theme}>Choose a conversation and open its Voice control to begin.</Label>:<>
 <Label theme={theme} bold>{targetTitle}</Label>
 <Label theme={theme} muted>Audio, recent chat, an outline and live updates go to the voice service. This conversation stores the transcript, receipts and recovery drafts. {settings.status==="ready"&&settings.values.syncContextOnHangup?"Eligible notes sync to this agent when you hang up.":"Automatic sync is off."} Brainstorm notes require review.</Label>
 {modes(mode,false)}
 <Button theme={theme} primary label={state.replacement?.agentId===agentId?"Start replacement call":"Start voice"} disabled={settings.status!=="ready"} onPress={begin}/>
 {settings.status!=="ready"&&<Label theme={theme} warn>Check GPT Voice settings before starting.</Label>}
 </>}
 </>}
 {!!state.connectingAgentId&&<Label theme={theme}>Connecting…</Label>}
 {own&&active&&<>
 <Label theme={theme} muted>{[active.provider,active.model,active.modeLabel,"Audio in this window"].filter(Boolean).join(" · ")}</Label>
 {receipt&&<LiveAudio theme={theme} started={receipt.call.started} muted={state.muted}/>}
 {other&&<View style={{gap:8}}>
 <Label theme={theme}>Switch from {currentTitle} to {targetTitle}? Unsent drafts stay in the original chat.</Label>
 <Button theme={theme} label="End call and review" onPress={()=>{setSwitching(true);void store.stopActive(stop)}}/>
 </View>}
 {modes(active.mode,true)}
 {active.mode!=="ordinary"&&<Label theme={theme} warn>{active.mode==="brainstorm"?"No delegation or automatic sync. Switch to Voice before sharing.":"Capture a draft for review. No automatic handoff."}</Label>}
 <Row><Button theme={theme} label="Concise updates" selected={active.concise} onPress={()=>change({concise:!active.concise})}/></Row>
 <Label theme={theme} bold>{active.workState==="awaiting_permission"?"Approval needed":active.workState==="working"?"Agent working":"Agent · "+active.workState}</Label>
 <Row>{["Transcript","Agent activity","Decisions"].map(t=><Button theme={theme} key={t} selected={tab===t} label={t} onPress={()=>setTab(t)}/>)}</Row>
 {tab==="Transcript"&&<>
 {active.recentTranscript.map(t=><View key={t.id} style={{gap:4}}><Label theme={theme} muted>{t.role==="user"?"You":"Voice"}</Label><Label theme={theme}>{t.text}</Label></View>)}
 {!!active.liveCaptionText&&<Label theme={theme}>{active.liveCaptionText}</Label>}
 </>}
 {tab==="Agent activity"&&receipt&&<Summary theme={theme} r={receipt}/>}
 </>}
 {receipt&&<>
 {!active&&<Summary theme={theme} r={receipt}/>}
 {switching&&!active&&<Label theme={theme}>Review the previous receipt here. Start a new call only when ready.</Label>}
 {tab!=="Decisions"&&<Button theme={theme} label={showHistory?"Hide call details":"Review transcript and sync"} onPress={()=>setShowHistory(!showHistory)}/>}
 {(showHistory||tab==="Decisions")&&<CallReview key={receipt.call.sessionId} call={receipt.call} theme={theme} revision={receipt.revision} decisions={tab==="Decisions"} disabled={active?.mode==="brainstorm"}/>}
 </>}
 <Row>{[["toggle-voice","Voice"],["mute-voice","Mute"],["interrupt-voice","Interrupt"],["show-work","Work"]].map(([id,label])=><Row key={id}><Label theme={theme} muted>{label}</Label><Shortcut action={id}/></Row>)}</Row>
 </ScrollView>
 {own&&<Row><Button theme={theme} selected={state.muted} label={state.muted?"Unmute":"Mute"} onPress={()=>store.toggleMute()}/>
 <Button theme={theme} label="Interrupt speech" onPress={()=>store.interruptSpeech()}/>
 <Button theme={theme} danger label="Hang up" onPress={()=>void store.stopActive(stop)}/></Row>}
 {!own&&state.connectingAgentId&&<Button theme={theme} label="Cancel start" onPress={()=>void store.stopActive(stop)}/>}
 </View>
}

export function VoiceSidebarPanel(props:PluginWorkspacePanelProps){
 const targets=useAgents({hosts:[props.host.id],where:a=>a.workspaceId===props.workspaceId&&!a.background&&a.status!=="closed"});
 return <VoiceSurface {...props} agentId={targets.length===1?targets[0].id:undefined}/>;
}
export function VoiceScreen(props:PluginScreenProps){
 const go=props.params.go;
 useEffect(()=>{if(go)props.navigation?.openAgent({agentId:go})},[go,props.navigation]);
 return <VoiceSurface {...props} agentId={props.params.agentId} workspaceId={props.params.workspaceId}/>;
}
export function VoicePopover(props:PluginComposerPillPopoverProps){
 return <View style={{height:480,maxWidth:420}}><VoiceSurface {...props} compact={props.layout.compact}/></View>;
}
function Footer(props:PluginPopoverProps){
 return <View style={{height:430,maxWidth:380}}><VoiceSurface {...props} compact/></View>;
}
export function VoiceSidebarFooterItem({openPopover}:PluginSidebarItemProps){
 const state=useLocalVoiceState();
 if(!state.remoteSession&&!state.receipt&&!state.error)return null;
 return <SidebarRow icon="AudioLines" label={state.remoteSession?(state.muted?"Voice muted":"Voice live"):"Voice receipt"} active={!!state.remoteSession} onPress={()=>openPopover(Footer)}/>;
}
export function VoiceComposerPill({agentId,workspaceId,layout,openPopover}:PluginComposerPillItemProps){
 const state=useLocalVoiceState();
 const settings=useSettings(gptVoiceSettings);
 const active=state.remoteSession;
 useEffect(()=>{
   if(!layout.compact&&settings.status==="ready"&&settings.values.autoOpenExplorer&&state.pinnedToExplorer)store.followWorkspaceIfPinned(workspaceId);
 },[layout.compact,settings.status,state.pinnedToExplorer,workspaceId,active?.sessionId]);
 return <ComposerPill icon={state.muted?"MicOff":"Mic"} label={active?active.agentId===agentId?"Voice live":"Switch voice here":"Voice"} onPress={()=>openPopover(VoicePopover)}/>;
}
export function VoiceTranscriptTimelineItem({
  theme,
  item,
}: PluginTimelineItemProps<VoiceTranscriptEntry>) {
  const isUser = item.data.role === "user";
  return (
    <View
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
        marginVertical: 4,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
        {isUser ? "You (Voice)" : "Voice Assistant"}
      </Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, marginTop: 2 }}>
        {item.data.text}
      </Text>
    </View>
  );
}

export function VoiceContextSyncTimelineItem({
  theme,
  item,
}: PluginTimelineItemProps<VoiceContextSyncData>) {
  return (
    <View
      style={{
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        marginVertical: 3,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        Synced {item.data.syncedTurns} spoken turn{item.data.syncedTurns === 1 ? "" : "s"} to coding
        agent context
        {item.data.summaryPreview ? `: ${item.data.summaryPreview}` : ""}
      </Text>
    </View>
  );
}
