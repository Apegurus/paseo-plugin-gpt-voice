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
    activeTurnBehavior: "queue",
    customInstructions: "",
    autoOpenExplorer: false,
  },
};
const agent = { id: "agent_test_1", title: "Voice module", workspaceId: "wks_test_1", status: "idle" };
const contributions = new Map(),
  listeners = new Map();
let serial = 0;
const client = new Proxy(
  {
    openSettings: (id) => render("addSettingsScreen:" + id),
    openScreen: ({ screenId, params }) => render(screenId, params),
    rpc: (def, input) => window.bridge(def.name, input),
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
const sdkClient = {
  useRpc: (def) => (input) => client.rpc(def, input),
  useSettings: () => settings,
  useAgents: () => [agent],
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
function Item({ label, hint, value, options, onValueChange }) {
  const name = options?.find((o) => o.value === value)?.label ?? (value ? "On" : "Off");
  const choose = () =>
    onValueChange?.(options ? (options.find((o) => o.value !== value)?.value ?? value) : !value);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={choose}
      style={{ gap: 5, padding: 12, borderBottomWidth: 1, borderColor: "#30455a" }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <Text style={{ color: "#eef5fb", fontWeight: "600", flexShrink: 1 }}>{label}</Text>
        <Text style={{ color: "#71dcce", flexShrink: 1 }}>{name}</Text>
      </View>
      {!!hint && <Text style={{ color: "#bdcfdf" }}>{hint}</Text>}
    </Pressable>
  );
}
const ui = {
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
  const key = name === "voice-home" ? "addScreen:voice-home" : name;
  const Component = contributions.get(key)?.Component;
  if (!Component) throw new Error("Missing component " + key);
  const show = (Content) =>
    root.render(
      <query.QueryClientProvider client={qc}>
        <Content
          theme={theme}
          layout={{ compact: false, platform: "web" }}
          agentId={agent.id}
          workspaceId={agent.workspaceId}
          openScreen={client.openScreen}
          close={() => {}}
        />
      </query.QueryClientProvider>,
    );
  root.render(
    <query.QueryClientProvider client={qc}>
      <Component
        host={{ id: "host" }}
        theme={theme}
        layout={{ compact: false, platform: "web" }}
        params={params}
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
  window.action = (id) =>
    contributions.get("addAction:" + id).run({ agent, workspace: { id: agent.workspaceId } });
  return [...contributions.keys()];
};
