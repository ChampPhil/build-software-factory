"use client";

import { ChatWorkspace } from "@/components/chat-workspace";
import { useTitle } from "@/components/title";

export default function HomePage() {
  useTitle("Chief of Staff");
  return <ChatWorkspace />;
}
