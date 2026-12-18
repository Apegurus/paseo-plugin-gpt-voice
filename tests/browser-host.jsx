import React from "react";
import * as jsx from "react/jsx-runtime";
import * as rn from "react-native-web";
import * as sdk from "@getpaseo/plugin";
import * as zod from "zod";
import * as query from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

const { Text, View, ScrollView, TextInput, Pressable } = rn;
const settings = {
  status: "ready",
  revision: "1",
  values: {
    voice: "account-default",
    recentTokenBudget: 2500,
    syncContextOnHangup: true,
    syncBrainstormNotes: true,
    spokenUpdates: "milestones",
    answerDelay: 2,
    activeTurnBehavior: "queue",
    customInstructions: "",
    autoOpenExplorer: false,
  },
};
const defaults = settings.values;
window.hostSettings = settings;
settings.save = async (values, revision) => {
  if (revision !== settings.revision) throw Error("Stale settings");
  settings.values = values;
  settings.revision = String(Number(settings.revision) + 1);
  return true;
};
settings.reset = async () => {
  settings.status = "ready";
  return settings.save(defaults, settings.revision);
};
const agent = { id: "agent_test_1", title: "Sign-in recovery", workspaceId: "wks_test_1", status: "idle" };
const contributions = new Map(),
  listeners = new Map();
let serial = 0;
const client = new Proxy(
  {
    openSettings: (id) => render("addSettingsScreen:" + id),
    openScreen: ({ screenId, params }) => render(screenId, params),
    rpc: (def, input) => {
      if (def.name === "settings.gpt-voice.read") return Promise.resolve(settings);
      if (def.name === "voice.start") window.conciseAtStart = input.concise;
      return window.bridge(def.name, input);
    },
    subscribe(_def, input, f) {
      const id = ++serial;
      listeners.set(id, f);
      const ready = window.observe(input, id);
      return {
        ready,
        release() {
          listeners.delete(id);
          return window.release(id);
        },
      };
    },
  },
  {
    get(t, k) {
      if (k in t) return t[k];
      if (k.startsWith("add"))
        return (def) => {
          const id = k + ":" + (def.id ?? def.kind ?? def.name ?? def.action);
          if (contributions.has(id)) throw Error("Duplicate registration " + id);
          contributions.set(id, def);
          return () => contributions.delete(id);
        };
    },
  },
);
window.emit = (id, event) => listeners.get(id)?.(event);
const theme = {
  colors: {
    foreground: "#eef5fb",
    foregroundMuted: "#aec0cf",
    accent: "#71dcce",
    accentForeground: "#0d2530",
    background: "#142637",
    surface0: "#142637",
    surface1: "#1c3246",
    surface2: "#283f52",
    border: "#43586a",
    statusWarning: "#ffd28d",
    statusDanger: "#ffa8a8",
    statusSuccess: "#80dfcb",
  },
};
const light = {
  colors: {
    ...theme.colors,
    surface0: "#fdfdff",
    surface1: "#faf9fe",
    surface2: "#eae8fc",
    foreground: "#202139",
    foregroundMuted: "#676a83",
    border: "#e8e8f4",
    accent: "#5743bc",
    accentForeground: "#ffffff",
    statusDanger: "#cb374d",
    statusWarning: "#8f3a12",
    statusSuccess: "#236340",
  },
};
// Representative glyphs for the host's named icon component.
function Icon({ name, size, color }) {
  const paths = {
    Info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.5",
    Settings2:
      "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
    Search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6",
    ChevronLeft: "M15 6l-6 6 6 6",
    ChevronRight: "M9 6l6 6-6 6",
    ChevronDown: "M6 9l6 6 6-6",
    ChevronUp: "M6 15l6-6 6 6",
    Headphones: "M3 14v-2a9 9 0 1 1 18 0v2M3 14h4v7H5a2 2 0 0 1-2-2ZM21 14h-4v7h2a2 2 0 0 0 2-2Z",
    AudioLines: "M2 10v4M6 5v14M10 3v18M14 8v8M18 5v14M22 10v4",
    Volume2: "M3 9h4l5-4v14l-5-4H3ZM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14",
    Activity: "M2 12h5l3-9 4 18 3-9h5",
    Shield: "M12 2c2 2 6 3 8 3v7c0 6-5 8-8 10-3-2-8-4-8-10V5q4 0 8-3Z",
    TextQuote: "M3 5h18M3 11h18M3 17h12M3 14v6",
    RotateCcw: "M3 4v6h6M3 10a9 9 0 1 1 2 9",
    Pin: "M14 3l7 7-3 1-4 5-1 5L3 11l5-1 5-4ZM8 16l-5 5",
    Pencil: "M3 21l1-5L17 3q2-2 4 0t0 4L8 20ZM14 6l4 4",
    Bookmark: "M6 3h12v18l-6-4-6 4Z",
    MessageSquare: "M3 5q0-2 2-2h14q2 0 2 2v12q0 2-2 2H7l-4 3Z",
    Keyboard: "M2 5h20v14H2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8",
    Mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 1 1-6 0ZM5 11v1a7 7 0 0 0 14 0v-1M12 19v3",
    MicOff: "M9 5a3 3 0 0 1 6 0v6M9 9v3a3 3 0 0 0 4 2.85M5 11.5a7 7 0 0 0 12.1 5M19 11v1M12 19v3M2 2l20 20",
    Phone: "M3 3h4l2 5-2 2a16 16 0 0 0 7 7l2-2 5 2v4C12 22 2 12 3 3Z",
  };
  if (!paths[name]) throw Error("Unexpected icon " + name);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      stroke={color}
      fill="none"
      strokeWidth="1.85"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const sdkClient = {
  useRpc: (def) => (input) => client.rpc(def, input),
  useSettings: () => settings,
  useAgents: () => (window.multiple ? [agent, { ...agent, id: "second" }] : [agent]),
  useAgent: (id) => (id === "second" ? { id, title: "Another project" } : id ? agent : null),
};
function Click({ label, onPress }) {
  return (
    <Pressable onPress={onPress}>
      <Text style={{ color: "#eef5fb" }}>{label}</Text>
    </Pressable>
  );
}
function Section({ title, children }) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: "#82eee4", fontSize: 18, fontWeight: "700" }}>{title}</Text>
      {children}
    </View>
  );
}
function Item({ label, hint, value, options, onValueChange, disabled }) {
  const c = (window.light ? light : theme).colors;
  const name = options?.find((o) => o.value === value)?.label ?? (value ? "On" : "Off");
  const choose = () =>
    onValueChange?.(options ? (options.find((o) => o.value !== value)?.value ?? value) : !value);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={choose}
      disabled={disabled}
      style={{ gap: 5, padding: 12, borderBottomWidth: 1, borderColor: c.border }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <Text style={{ color: c.foreground, fontWeight: "600", flexShrink: 1 }}>{label}</Text>
        <Text style={{ color: c.accent, flexShrink: 1 }}>{name}</Text>
      </View>
      {!!hint && <Text style={{ color: c.foregroundMuted }}>{hint}</Text>}
    </Pressable>
  );
}
const ui = {
  Icon,
  ScrollView,
  TextInput,
  Shortcut: () => null,
  ComposerPill: Click,
  SidebarRow: Click,
  SettingsCard: ({ children }) => (
    <View style={{ backgroundColor: "#1c3246", borderRadius: 12 }}>{children}</View>
  ),
  SettingsSection: Section,
  SettingsSwitch: Item,
  SettingsSelect: Item,
  SettingsAction: Click,
  useToast: () => ({ show() {}, error() {} }),
};
const host = {
  "@getpaseo/plugin": sdk,
  "@getpaseo/plugin/client": sdkClient,
  "@getpaseo/plugin/client/ui": ui,
  zod,
  react: React,
  "react/jsx-runtime": jsx,
  "react-native": rn,
  "@tanstack/react-query": query,
};
const root = createRoot(document.getElementById("root")),
  qc = new query.QueryClient();
function render(name, params = {}) {
  const selectedTheme = { ...(window.light ? light : theme), fontSize: { base: window.base ?? 14 } };
  const key = name === "voice-home" ? "addScreen:voice-home" : name;
  const Component = contributions.get(key)?.Component;
  if (!Component) throw new Error("Missing component " + key);
  const show = (Content) =>
    root.render(
      <query.QueryClientProvider client={qc}>
        <Content
          theme={selectedTheme}
          layout={{ compact: innerWidth <= 420, platform: "web" }}
          {...(key.startsWith("addComposerPillItem:")
            ? { agentId: agent.id, workspaceId: agent.workspaceId }
            : {})}
          openScreen={client.openScreen}
          close={() => {}}
        />
      </query.QueryClientProvider>,
    );
  root.render(
    <query.QueryClientProvider client={qc}>
      <Component
        host={{ id: "host" }}
        theme={selectedTheme}
        layout={{ compact: innerWidth <= 420, platform: "web" }}
        params={params}
        item={params.item}
        timestamp={new Date()}
        workspaceId={agent.workspaceId}
        agentId={agent.id}
        openScreen={client.openScreen}
        openPopover={show}
        navigation={{ openAgent: ({ agentId }) => (window.destination = agentId) }}
      />
    </query.QueryClientProvider>,
  );
}
window.render = render;
window.install = (source) => {
  const entry = { exports: {} };
  new Function("module", "exports", "require", source)(entry, entry.exports, (key) => host[key]);
  const cleanup = entry.exports.default(client);
  window.uninstall = () => {
    root.unmount();
    cleanup();
    return contributions.size + listeners.size;
  };
  window.entry = (key, props) => contributions.get(key)?.transform?.(props);
  window.slash = (args = "") =>
    contributions
      .get("addSlashCommand:voice")
      .onSubmit({ agent, workspace: { id: agent.workspaceId }, args });
  window.action = (id) =>
    contributions.get("addAction:" + id).run({ agent, workspace: { id: agent.workspaceId } });
  return [...contributions.keys()];
};
