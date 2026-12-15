"use client";

import { useApp } from "@/components/app";
import { ChatWorkspace } from "@/components/chat-workspace";
import { useTitle } from "@/components/title";

export default function HomePage() {
  const { needs } = useApp();
  useTitle(needs.length > 0 ? `(${needs.length}) Chief of Staff` : "Chief of Staff");
  return <ChatWorkspace />;
}
