import type { PersonalAgentAccess, PersonalAgentTool } from "@openwork/types/den/personal-agents";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/i18n";

import type { AgentsRuntime } from "./agents-runtime";
import { agentsQueryRoot } from "./use-agents";

type Target = { teamId: string; channelId: string };

type PostingProps = {
  runtime: Pick<AgentsRuntime, "client" | "organizationId" | "denBaseUrl" | "principal">;
  agentId: string;
  tools: PersonalAgentTool[];
  saving: boolean;
  onChange: (name: string, access: PersonalAgentAccess) => void;
};

export function AgentSlackPosting(props: PostingProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-2 border-t border-border/60 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">{t("agents.slack_posting")}</h4>
        <PublicPart path="agents.settings.posting.toggle" value={{ label: open ? t("agents.slack_close") : t("agents.slack_add"), expanded: open, invoke: () => setOpen(!open) }}>
          {({ label, invoke }) => (
            <Button type="button" variant="outline" size="xs" aria-expanded={open} onClick={invoke}>
              {label}
            </Button>
          )}
        </PublicPart>
      </div>
      <p className="text-muted-foreground">{t("agents.slack_posting_hint")}</p>
      {open && <PostingForm {...props} />}
    </section>
  );
}

function PostingForm({ runtime, agentId, tools, saving, onChange }: PostingProps) {
  const { client, organizationId } = runtime;
  const workspaces = useQuery({
    queryKey: [...agentsQueryRoot(runtime), agentId, "slack-posting"],
    queryFn: () => client.checkAgentSlackPosting(organizationId, agentId),
    retry: false,
  });
  const [workspace, setWorkspace] = useState("");
  const [channel, setChannel] = useState("");
  const check = useMutation({
    mutationFn: (target: Target) => client.checkAgentSlackPosting(organizationId, agentId, target),
    retry: false,
  });
  if (workspaces.isPending) return <p role="status">{t("agents.slack_checking")}</p>;
  if (workspaces.isError) return <p role="alert">{t("agents.slack_failed")}</p>;
  const teams = workspaces.data.workspaces;
  if (!teams.length) return <p>{t("agents.slack_connect")}</p>;
  const teamId = workspace || (teams.length === 1 ? teams[0] : "");
  const channelId = channel.trim();
  const toolName = `slack_post:${agentId}:${teamId}:${channelId}`;
  const valid = /^C[A-Z0-9]{8,63}$/.test(channelId) && toolName.length <= 128;
  const grant = tools.find((tool) => tool.name === toolName);
  const verified = check.variables?.teamId === teamId && check.variables.channelId === channelId && check.data?.channel;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Select value={teamId || null} onValueChange={(value) => { setWorkspace(value ?? ""); check.reset(); }}>
          <SelectTrigger size="sm" className="text-xs" aria-label={t("agents.slack_workspace")}>
            <SelectValue placeholder={t("agents.slack_workspace")} />
          </SelectTrigger>
          <SelectContent>{teams.map((team) => <SelectItem key={team} value={team}>{team}</SelectItem>)}</SelectContent>
        </Select>
        <PublicPart path="agents.settings.posting.channel" value={{ placeholder: t("agents.slack_channel") }}>
          {({ placeholder }) => (
            <Input className="h-8 min-w-28 flex-1 sm:text-xs" aria-label={t("agents.slack_channel")} placeholder={placeholder}
              value={channel} onChange={(event) => { setChannel(event.target.value); check.reset(); }} />
          )}
        </PublicPart>
        <PublicPart path="agents.settings.posting.check" value={{ disabled: !teams.includes(teamId) || !valid || check.isPending }}>
          {({ disabled }) => (
            <Button type="button" variant="secondary" size="sm" disabled={disabled}
              onClick={() => check.mutate({ teamId, channelId })}>
              {check.isPending ? t("agents.slack_checking") : t("agents.slack_check")}
            </Button>
          )}
        </PublicPart>
      </div>
      {channelId && !valid && <p className="text-muted-foreground">{t("agents.slack_invalid")}</p>}
      {check.isError && <p role="alert">{t("agents.slack_failed")}</p>}
      {check.isSuccess && !verified && <p role="status">{t("agents.slack_unavailable")}</p>}
      {verified && (
        <div className="space-y-2">
          <p role="status" className="wrap-anywhere">{t("agents.slack_verified", { channel: verified })}</p>
          {grant ? (
            grant.chosen === "allow" && grant.access === "allow"
              ? <TestPost key={toolName} client={client} organizationId={organizationId} agentId={agentId} channel={verified} target={{ teamId, channelId }} saving={saving} />
              : <p className="text-muted-foreground">{t("agents.slack_existing")}</p>
          ) : (
            <div className="flex gap-1">
              <Button type="button" size="xs" disabled={saving} onClick={() => onChange(toolName, "allow")}>{t("agents.permissions_allow")}</Button>
              <Button type="button" size="xs" variant="outline" disabled={saving} onClick={() => onChange(toolName, "ask")}>{t("agents.permissions_ask")}</Button>
              <Button type="button" size="xs" variant="outline" disabled={saving} onClick={() => onChange(toolName, "block")}>{t("agents.permissions_block")}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TestPost({ client, organizationId, agentId, channel, target, saving }: Pick<PostingProps, "agentId" | "saving"> & Pick<AgentsRuntime, "client" | "organizationId"> & { channel: string; target: Target }) {
  const [confirm, setConfirm] = useState(false);
  const test = useMutation({ mutationFn: () => client.testAgentSlackPosting(organizationId, agentId, target), retry: false });
  if (test.isSuccess) return <p role="status">{t("agents.slack_sent", { channel })}</p>;
  if (test.isError) return <p role="alert">{t("agents.slack_unconfirmed")}</p>;
  if (!confirm) return <Button type="button" size="xs" variant="outline" disabled={saving} onClick={() => setConfirm(true)}>{t("agents.slack_test")}</Button>;
  return (
    <div className="space-y-2">
      <p className="wrap-anywhere">{t("agents.slack_confirm", { channel, workspace: target.teamId })}</p>
      <div className="flex gap-1">
        <Button type="button" size="xs" disabled={saving || test.isPending} onClick={() => test.mutate()}>{t("agents.slack_confirm_send")}</Button>
        <Button type="button" size="xs" variant="ghost" disabled={test.isPending} onClick={() => setConfirm(false)}>{t("agents.slack_cancel")}</Button>
      </div>
    </div>
  );
}
