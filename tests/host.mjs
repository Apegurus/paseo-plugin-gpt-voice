export function createFakePaseo(options = {}) {
  const agentId = options.agentId ?? "agent_test_1";
  const rows = [...(options.initialRows ?? [])];
  let epoch = "ep_1";
  let retirements = [];
  let status = "idle";
  const timelineListeners = new Set(),
    agentListeners = new Set(),
    queueListeners = new Set();
  let activeTurn = null;
  let queue = [];
  let pending = [];
  function sub(set, listener) {
    set.add(listener);
    const remove = () => set.delete(listener);
    remove.ready = Promise.resolve();
    return remove;
  }
  const sentMessages = [];
  const runCalls = [];
  const waitCalls = [];
  const appendedItems = [];
  const metadataPatches = [];
  const turns = new Map();
  let latest;
  let reloadCalls = 0;

  const nextSeq = () => (rows.length === 0 ? 1 : rows[rows.length - 1].seq + 1);

  const api = {
    agents: {
      ref(id) {
        return {
          id,
          async refresh() {
            if (options.onRefresh) await options.onRefresh(id);
            if (id !== agentId) return null;
            return {
              agent: {
                id: agentId,
                workspaceId: "wks_test_1",
                cwd: "/projects/demo",
                provider: options.provider ?? "codex",
                model: options.model ?? "gpt-5.4",
                title: "Existing Test Chat",
                status,
                activeTurn,
                currentModeId: "auto",
                availableModes: [{ id: "auto", label: "Default Permissions" }],
                capabilities: {
                  supportsToolInvocations: true,
                  supportsMcpServers: true,
                },
                pendingPermissions: options.getPendingPermissions ? options.getPendingPermissions() : pending,
                runtimeInfo: {
                  provider: options.provider ?? "codex",
                  model: options.model ?? "gpt-5.4",
                  sessionId: options.providerSessionId ?? "thr_existing_123",
                },
                persistence: { sessionId: options.providerSessionId ?? "thr_existing_123" },
              },
              project: null,
            };
          },
          async commands() {
            return {
              commands: [{ name: "verify" }, { name: "plan" }],
              error: null,
            };
          },
          async reload() {
            reloadCalls++;
            status = "idle";
            return null;
          },
          async send(text, sendOpts) {
            const id = sendOpts.messageId;
            const work =
              (text.includes("Requested task:") && !sendOpts.activeTurnBehavior?.includes("steer")) ||
              (text.includes("Requested task:") && !runCalls.length);
            if (work) runCalls.push({ text, options: sendOpts });
            else sentMessages.push({ text, options: sendOpts });
            // Some providers publish rows without a turn identity.
            const turnId = options.anonymous ? undefined : "turn-" + id;
            await options.send?.(text, sendOpts);
            rows.push({ seq: nextSeq(), turnId, item: { type: "user_message", text, messageId: id } });
            if (work) {
              status = "running";
              latest = turnId;
              turns.set(
                turnId,
                Promise.resolve(
                  options.runHandler?.(text, sendOpts, rows, nextSeq) ?? { status: "idle", reply: "Done." },
                ),
              );
            }
          },
          async waitForFinish(timeoutMs) {
            const turnId = latest;
            const started = await turns.get(turnId);
            turns.delete(turnId);
            if (started && started.status === "idle") {
              rows.push({
                seq: nextSeq(),
                turnId,
                item: { type: "assistant_message", text: started.lastMessage || started.reply },
              });
              return started;
            }
            waitCalls.push({ timeoutMs });
            const outcome = options.waitHandler
              ? await options.waitHandler(waitCalls.length, rows, nextSeq)
              : { status: "idle", reply: "Finished after wait." };
            if (outcome.reply || outcome.lastMessage) {
              rows.push({
                seq: nextSeq(),
                turnId,
                item: { type: "assistant_message", text: outcome.lastMessage || outcome.reply },
              });
            }
            status = outcome.status === "error" ? "error" : outcome.status === "idle" ? "idle" : "running";
            return {
              status: outcome.status,
              error: outcome.error ?? null,
              lastMessage: outcome.lastMessage ?? null,
              final: null,
            };
          },
          async setMetadata(patch) {
            metadataPatches.push(patch);
          },
          subscribe(f) {
            return sub(agentListeners, f);
          },
          queue: {
            async list() {
              return { items: queue };
            },
            subscribe(f) {
              return sub(queueListeners, f);
            },
          },
          timeline: {
            async refetch(opts) {
              if (options.onRefetch) await options.onRefetch(opts);
              const pageLimit = opts?.limit ?? 120;
              let slice = rows;
              if (opts?.direction === "before" && typeof opts.cursor === "string") {
                const beforeSeq = Number(opts.cursor);
                slice = rows.filter((r) => r.seq < beforeSeq);
              }
              if (opts?.direction === "before" && typeof opts.cursor === "object") {
                slice = rows
                  .filter((r) => (r.anchor ?? r.seq) < opts.cursor.seq)
                  .sort((a, b) => (a.anchor ?? a.seq) - (b.anchor ?? b.seq));
              }
              const pageRows = slice.slice(-pageLimit);
              const firstSeq = pageRows[0]?.seq ?? 0;
              const hasOlder = rows.some((r) => r.seq < firstSeq);
              const maxSeq = rows.length === 0 ? 0 : rows[rows.length - 1].seq;
              return {
                ...options.page?.(opts),
                epoch,
                entries: pageRows.map((r) => ({
                  seqStart: r.seq,
                  seqEnd: r.seq,
                  item: r.item,
                  turnId: r.turnId,
                })),
                retirements,
                hasOlder,
                startCursor: hasOlder ? String(firstSeq) : null,
                window: { minSeq: rows[0]?.seq ?? 0, maxSeq, nextSeq: maxSeq + 1 },
                agent: { status, pendingPermissions: [] },
              };
            },
            async append(item) {
              if (options.onAppend) await options.onAppend(item);
              item = { ...item, pluginId: "gpt-voice" };
              appendedItems.push(item);
              const index = rows.findIndex((r) => r.item.type === "plugin" && r.item.id === item.id);
              const anchor = rows[index]?.anchor ?? rows[index]?.seq;
              if (index >= 0) rows.splice(index, 1);
              const seq = nextSeq();
              rows.push({ seq, item, anchor });
              return { seq, epoch };
            },
            subscribe(f) {
              return sub(timelineListeners, f);
            },
          },
        };
      },
    },
  };

  return {
    api,
    event(event) {
      if (event.type === "timeline") rows.push({ seq: nextSeq(), turnId: event.turnId, item: event.item });
      for (const listener of timelineListeners) listener({ agentId, event });
    },
    setQueue(items) {
      queue = items;
      for (const listener of queueListeners) listener({ items });
    },
    async update(patch) {
      if ("activeTurn" in patch) activeTurn = patch.activeTurn;
      if (patch.status) status = patch.status;
      if (patch.pendingPermissions) pending = patch.pendingPermissions;
      const { agent } = await api.agents.ref(agentId).refresh();
      for (const listener of agentListeners) listener({ kind: "upsert", agent: { ...agent, ...patch } });
    },
    rows,
    sentMessages,
    runCalls,
    waitCalls,
    appendedItems,
    metadataPatches,
    getReloadCalls: () => reloadCalls,
  };
}

export function createFakeTransport(options = {}) {
  let callbacks = null;
  let initialItemsSeen = [];
  let instructionsSeen = "";
  let voiceSeen;
  const briefings = [];
  const delegationContexts = [];
  const sessionContexts = [];
  let closedCount = 0;
  let openCalls = 0;

  const adapter = {
    async open(opts) {
      openCalls++;
      if (options.onOpen) await options.onOpen(opts, openCalls);
      callbacks = opts.callbacks;
      initialItemsSeen = opts.initialItems;
      instructionsSeen = opts.instructions;
      voiceSeen = opts.voice;
      return {
        callId: `rtc_fake_${openCalls}`,
        answerSdp: "v=0\r\nfake-answer",
        sendBriefing(update) {
          briefings.push(update);
        },
        sendDelegationContext(id, channel, text) {
          delegationContexts.push({ id, channel, text });
        },
        sendSessionContext(channel, text) {
          sessionContexts.push({ channel, text });
        },
        close() {
          closedCount++;
        },
      };
    },
  };

  return {
    adapter,
    getCallbacks: () => callbacks,
    getInitialItems: () => initialItemsSeen,
    getInstructions: () => instructionsSeen,
    getVoice: () => voiceSeen,
    briefings,
    delegationContexts,
    sessionContexts,
    getClosedCount: () => closedCount,
    getOpenCalls: () => openCalls,
  };
}
