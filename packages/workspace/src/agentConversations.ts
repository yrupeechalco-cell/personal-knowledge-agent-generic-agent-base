import type { AgentAttachment, AgentDiff, AgentMessage } from "@knowledge-agent/agent";
import { useState } from "react";
import type { SessionUsage } from "./agentRequestModel";

export interface AgentSessionSnapshot {
  usage?: SessionUsage;
  memoryStart?: number;
  id: string;
  title: string;
  messages: AgentMessage[];
  diffs: AgentDiff[];
  prompt: string;
  pinnedPaths: string[];
  attachments: AgentAttachment[];
  savedAt: string;
}

export interface AgentConversationSession {
  usage?: SessionUsage;
  memoryStart?: number;
  id: string;
  label: string;
  messages: AgentMessage[];
  diffs: AgentDiff[];
  prompt: string;
  pinnedPaths: string[];
  attachments: AgentAttachment[];
  createdAt: string;
}

export function createAgentConversationSession(label: string): AgentConversationSession {
  return {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    label,
    messages: [],
    diffs: [],
    prompt: "",
    pinnedPaths: [],
    attachments: [],
    createdAt: new Date().toISOString()
  };
}

export function updateConversationById<T extends { id: string }>(items: T[], id: string, updater: (item: T) => T): T[] {
  return items.map((item) => (item.id === id ? updater(item) : item));
}

export function removeAgentConversationSession<T extends { id: string; label: string }>(
  sessions: T[],
  sessionId: string,
  activeSessionId: string
): { sessions: T[]; nextActiveSessionId: string | null } {
  const removedIndex = sessions.findIndex((session) => session.id === sessionId);
  if (removedIndex < 0) return { sessions, nextActiveSessionId: activeSessionId || sessions[0]?.id || null };
  const remaining = sessions
    .filter((session) => session.id !== sessionId)
    .map((session, index) => ({ ...session, label: String(index + 1) }));
  const nextActiveSessionId =
    activeSessionId === sessionId
      ? remaining[Math.min(removedIndex, remaining.length - 1)]?.id ?? null
      : activeSessionId || remaining[0]?.id || null;
  return { sessions: remaining, nextActiveSessionId };
}


type Provider = "offline" | "deepseek" | "codex";

interface Conversations {
  sessions: AgentConversationSession[];
  activeId: string | null;
  history: AgentSessionSnapshot[];
}

function blank(): Conversations {
  return { sessions: [createAgentConversationSession("1")], activeId: null, history: [] };
}

const initial = () => ({ offline: blank(), deepseek: blank(), codex: blank() });

// Async callbacks capture the provider that started a turn, never the one visible when it finishes.
export function useAgentConversations(provider: Provider) {
  const [all, setAll] = useState(initial);
  const current = all[provider];
  function update(change: (state: Conversations) => Conversations) {
    setAll((prev) => ({ ...prev, [provider]: change(prev[provider]) }));
  }
  // Preserve the visible transcript but keep older replies and tool output out
  // of future model prompts when a vault restricts what can be shared.
  function restrictContext(notice: string) {
    function restrict<T extends AgentSessionSnapshot | AgentConversationSession>(item: T): T {
      return {
        ...item,
        messages: item.messages.map((message) => message.status === "thinking"
          ? { ...message, content: notice, status: undefined } : message),
        memoryStart: item.messages.length,
        diffs: [], pinnedPaths: [], usage: undefined
      };
    }
    function sanitize(group: Conversations): Conversations {
      return { ...group, sessions: group.sessions.map(restrict), history: group.history.map(restrict) };
    }
    setAll((prev) => ({ offline: sanitize(prev.offline), deepseek: sanitize(prev.deepseek), codex: sanitize(prev.codex) }));
  }
  function relocatePinned(relocate: (path: string) => string) {
    function remap<T extends { pinnedPaths: string[] }>(item: T): T {
      return { ...item, pinnedPaths: item.pinnedPaths.map(relocate) };
    }
    function move(group: Conversations): Conversations {
      return { ...group, sessions: group.sessions.map(remap), history: group.history.map(remap) };
    }
    setAll((prev) => ({ offline: move(prev.offline), deepseek: move(prev.deepseek), codex: move(prev.codex) }));
  }
  return {
    agentSessions: current.sessions,
    activeAgentSessionId: current.activeId,
    agentSessionHistory: current.history,
    setAgentSessions(sessions: AgentConversationSession[] | ((previous: AgentConversationSession[]) => AgentConversationSession[])) {
      update((group) => ({ ...group, sessions: typeof sessions === "function" ? sessions(group.sessions) : sessions }));
    },
    setActiveAgentSessionId(activeId: string | null) {
      update((group) => ({ ...group, activeId }));
    },
    setAgentSessionHistory(history: AgentSessionSnapshot[] | ((previous: AgentSessionSnapshot[]) => AgentSessionSnapshot[])) {
      update((group) => ({ ...group, history: typeof history === "function" ? history(group.history) : history }));
    },
    relocatePinned,
    restrictContext,
    resetConversations() { setAll(initial()); }
  };
}
