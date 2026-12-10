"use client";

import { useParams } from "next/navigation";
import { ChatView } from "@/components/ChatView";

export default function ChatPage() {
  const { id } = useParams<{ id: string }>();
  return <ChatView key={id} conversationId={id} />;
}
