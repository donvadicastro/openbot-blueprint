# The pinned upstream Software Engineer image with its idle limit removed from the AG-UI server.
# Upstream closes a request that sends nothing for 120 seconds, which cuts a turn whose local
# model is still thinking quietly. Bun treats an idleTimeout of 0 as no limit; the workflow turn
# deadline (WORKFLOW_TURN_TIMEOUT_MS) still bounds every turn.
FROM implementer-upstream

RUN sed -i 's/idleTimeout: 120,/idleTimeout: 0,/' /app/agent-langgraph/src/index.ts \
  && grep -q 'idleTimeout: 0,' /app/agent-langgraph/src/index.ts
