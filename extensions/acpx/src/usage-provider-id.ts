/** Usage entry id of an ACP agent; prefixed so it cannot shadow a model provider. */
export function acpAgentUsageProviderId(agentId: string): string {
  return `acp-${agentId}`;
}
