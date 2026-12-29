"use client";

import { createContext, useContext } from "react";
import type { ConversationListRow } from "@/lib/data/conversations";

/** The chats the inbox list already holds, for anything inside the open chat —
 *  so choosing one (forwarding) costs no extra query. */
const InboxChatsContext = createContext<ConversationListRow[]>([]);
export const InboxChatsProvider = InboxChatsContext.Provider;
export const useInboxChats = () => useContext(InboxChatsContext);
