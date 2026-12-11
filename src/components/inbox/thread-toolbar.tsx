"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  UserCircle2,
  CheckCircle2,
  RotateCcw,
  KanbanSquare,
  Bot,
  Headset,
  SlidersHorizontal,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TcaButton } from "@/components/inbox/tca-button";
import { STAGE_ORDER, STAGE_LABELS, type LeadStage } from "@/lib/types";
import {
  assignConversation,
  setConversationStatus,
  setStage,
  setBotEnabled,
  setStaffChat,
} from "@/app/(app)/inbox/[id]/actions";

interface Member {
  id: string;
  full_name: string | null;
  email: string | null;
}

export function ThreadToolbar({
  conversationId,
  assignedTo,
  status,
  stage,
  botEnabled,
  isStaffChat,
  members,
  patientName,
  defaultBranch,
}: {
  conversationId: string;
  assignedTo: string | null;
  status: "open" | "closed";
  stage: LeadStage;
  botEnabled: boolean;
  isStaffChat: boolean;
  members: Member[];
  patientName: string;
  defaultBranch: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);

  const onAssign = (value: string) => {
    start(async () => {
      await assignConversation(conversationId, value || null);
      router.refresh();
    });
  };

  const onStage = (value: string) => {
    start(async () => {
      await setStage(conversationId, value as LeadStage);
      router.refresh();
    });
  };

  const toggleStatus = () => {
    start(async () => {
      await setConversationStatus(
        conversationId,
        status === "open" ? "closed" : "open",
      );
      router.refresh();
    });
  };

  const toggleBot = () => {
    start(async () => {
      await setBotEnabled(conversationId, !botEnabled);
      router.refresh();
    });
  };

  const toggleStaffChat = () => {
    start(async () => {
      await setStaffChat(conversationId, !isStaffChat);
      router.refresh();
    });
  };

  return (
    <div className="flex shrink-0 flex-col border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2 sm:px-4 sm:py-2">
      {/* Desktop: inline selects; Mobile: collapsible 2-column row below quick actions */}
      <div
        className={
          mobileDetailsOpen
            ? "order-2 mt-1.5 grid grid-cols-2 gap-1.5 sm:order-none sm:mt-0 sm:contents"
            : "hidden sm:contents"
        }
      >
        <div className="flex min-w-0 items-center gap-1.5 sm:contents">
          <UserCircle2 className="h-4 w-4 shrink-0 text-slate-400" />
          <select
            aria-label="Assign teammate"
            value={assignedTo ?? ""}
            onChange={(e) => onAssign(e.target.value)}
            disabled={pending}
            className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-surface px-2 text-base text-slate-700 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:opacity-50 sm:h-8 sm:max-w-[150px] sm:text-sm"
          >
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name ?? m.email}
              </option>
            ))}
          </select>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 sm:contents">
          <KanbanSquare className="h-4 w-4 shrink-0 text-slate-400" />
          <select
            aria-label="Lead stage"
            value={stage}
            onChange={(e) => onStage(e.target.value)}
            disabled={pending}
            className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-surface px-2 text-base text-slate-700 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:opacity-50 sm:h-8 sm:flex-none sm:text-sm"
          >
            {STAGE_ORDER.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Quick actions: single compact scrollable strip on mobile, inline on desktop */}
      <div className="order-1 flex items-center gap-1.5 overflow-x-auto sm:order-none sm:contents">
        <button
          type="button"
          onClick={toggleBot}
          disabled={pending}
          title={
            botEnabled
              ? "AI auto-reply is ON — click to pause the bot for this chat"
              : "AI auto-reply is OFF — click to let the bot answer this chat"
          }
          className={
            botEnabled
              ? "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-violet-100 px-2.5 text-xs font-medium text-violet-700 hover:bg-violet-200 disabled:opacity-50"
              : "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-surface px-2.5 text-xs font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-50"
          }
        >
          <Bot className="h-4 w-4" />
          {botEnabled ? "AI on" : "AI off"}
        </button>

        <button
          type="button"
          onClick={toggleStaffChat}
          disabled={pending}
          title={
            isStaffChat
              ? "This contact is marked as clinic STAFF (internal chat) — the AI bot never replies here. Click to unmark."
              : "Mark this contact as clinic STAFF (internal chat): the AI bot will never reply or auto-resume in this conversation."
          }
          className={
            isStaffChat
              ? "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-2.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              : "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-surface px-2.5 text-xs font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-50"
          }
        >
          <Headset className="h-4 w-4" />
          Staff
        </button>

        <TcaButton
          conversationId={conversationId}
          patientName={patientName}
          defaultBranch={defaultBranch}
        />

        <button
          type="button"
          onClick={() => setMobileDetailsOpen((o) => !o)}
          aria-expanded={mobileDetailsOpen}
          aria-label="Toggle assignee and stage controls"
          className={
            mobileDetailsOpen || assignedTo || stage !== "new"
              ? "flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-brand-200 bg-brand-50 px-2 text-xs font-medium text-primary sm:hidden"
              : "flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-300 bg-surface px-2 text-xs font-medium text-slate-600 sm:hidden"
          }
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>{STAGE_LABELS[stage]}</span>
          <ChevronDown
            className={
              mobileDetailsOpen
                ? "h-3.5 w-3.5 rotate-180 transition-transform"
                : "h-3.5 w-3.5 transition-transform"
            }
          />
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span
            className={
              status === "open"
                ? "hidden rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-primary sm:inline-flex"
                : "hidden rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600 sm:inline-flex"
            }
          >
            {status === "open" ? "Open" : "Closed"}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={toggleStatus}
            disabled={pending}
            className="h-8 shrink-0 whitespace-nowrap"
          >
            {status === "open" ? (
              <>
                <CheckCircle2 className="h-4 w-4" /> Close
              </>
            ) : (
              <>
                <RotateCcw className="h-4 w-4" /> Reopen
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
