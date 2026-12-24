"use client";

import { useState } from "react";
import AgentOperationsPage from "@/app/(admin)/admin/_components/AgentOperationsPage";
import { ModelRuntimeSettings } from "@/components/admin/ModelRuntimeSettings";

export default function AdminGatewayPage() {
  const [revision, setRevision] = useState(0);
  return (
    <div className="pp-gateway grid min-w-0 gap-4">
      <div className="mx-auto w-full max-w-7xl px-5 sm:px-8">
        <ModelRuntimeSettings onSaved={() => setRevision(value => value + 1)} />
      </div>
      <AgentOperationsPage key={revision} view="gateway" />
    </div>
  );
}
