# Paged DM conversations and reaction details — implementation plan

[Mobile #230](https://github.com/Concord-Voice/Mobile/issues/230) · [Design](../specs/2026-12-26-230-dm-collection-pages-design.md) · 26 December 2026

## Scope and coordination

Deliver a capability-aware DM reader and reaction sheet in the current TypeScript and React Native client. Use the existing API and DM subscription. No change to message custody, participant limits, server rollout or unrelated screens. The API owner controls shared edits to `src/core/ConcordApi.ts`. The conversation owner coordinates history and event reconciliation in `src/state/conversation.ts`.

Write each regression test first, reproduce the gap with synthetic fixtures, then implement the smallest change that satisfies it. Test names below are under `src/__tests__/`.

### 1. Discover support and bind request scope · API owner

- [ ] In `core.test.ts` and `concordApiDmFriends.test.ts` test a supported server, false or missing flag, missing endpoint, malformed payload, transient failure, 429, API switch, logout, resume and same-login rotation. Assert concurrent callers share discovery and no credentials reach the public probe.
- [ ] Extend `src/core/ConcordApi.ts` with a same-origin, credential-free capabilities request and an in-memory connection decision. Keep the existing client identity and session flow for authenticated collection calls. Use the endpoint version under the current API base. Clear the decision when the connection changes.
- [ ] Carry an optional cancellation signal through collection reads into the timeout path. Keep the existing recovery limit and identity checks. Expose only the response code and retry information needed for a safe retry. Do not retain raw error bodies. Cover abort during recovery and after a subsequent login.
- [ ] Implement a typed, encoded query path for supported fields. Verify custom emoji tokens, multi-code-point Unicode, long opaque cursors and reserved characters round-trip once. Preserve the exact legacy paths when support is absent.

### 2. Traverse and publish DM snapshots · DM state owner, after 1

- [ ] Test both reader projections against identical fixtures. Include zero, one, 50, 51 and over 100 conversations, short nonterminal pages, tied activity, hidden groups, a duplicate ID in a moving list, missing cursor, repeated cursor and an error after the first page. Assert a valid empty terminal response can replace prior data.
- [ ] Replace the independent list requests in `conversations()` and `listDmConversations()` with a shared ordered traversal. Keep response validation explicit before calling `parseDmConversation`. Adopt only a complete snapshot. Test restart after `invalid_page` and a user-controlled retry when restart fails.
- [ ] Extend `dmService.test.ts` and `realtimeBridge.test.ts` through deferred page promises. Exercise simultaneous tab, startup and reconnect refreshes, invite, hide, leave, unread change, access loss and account reset. Ensure older pages never restore removed rows. Reuse per-ID and lifecycle checks in `src/services/dmService.ts`.
- [ ] Update `src/services/realtimeBridge.ts` and `src/stores/dmStore.ts` to preserve negotiated order, retain newer events and coalesce activity-driven refreshes. Keep the legacy comparator available on the old path. Bound retries and release staging buffers on invalidation.
- [ ] In `dmFriendsUi.test.tsx` and `dmPreviewCache.test.ts` put a newly active, old-created deferred thread first. Check the richer and simpler projections, preserved ordering and distinct empty and deferred labels. Update `src/ui/MessagesTab.tsx` and the DM models. Opening the conversation should use the ordinary history path. Assert no automatic fan-out for previews.

### 3. Normalize reaction responses · API and conversation owners, after 1

- [ ] Add typed summaries and independent symbol and people continuations in `src/types/chat.ts` and `src/core/ConcordApi.ts`. Test optional custom metadata, missing users, optional display names, equal timestamps, zero results and 21 historical symbols. Keep people outside the persistent conversation and message state.
- [ ] Negotiate `reaction_summary=v1` on the existing DM history fetch. Pass metadata through `DmEncrypted` and `ChatLine` without modifying body processing, attachments, key version or the order of displayed messages. Keep old-server message rendering unchanged.
- [ ] Add an exact-symbol PUT and two filtered GET shapes on the shared message reaction route. Verify a single mutation per intentional tap, final-symbol removal, an absent summary, capacity conflict, throttling and uncertain response. Reconcile uncertain state with a read before allowing another toggle. No automatic repetition of a potentially completed write.

### 4. Deliver updates to the active conversation · protocol owner, after 3

- [ ] Extend `wsEvents.test.ts` and `conversation.test.ts`. Add a focused DM socket test if needed. Supply added, removed and deleted events before history resolves, after a local toggle, after disconnect and for a different conversation. Test invalid IDs, contradictory aliases and obsolete generations.
- [ ] Update `src/protocol/wsEvents.ts` to validate both summary shapes and preserve the DM identifier. Keep existing non-DM event validation. Accept events only within the currently subscribed DM. Preserve the legacy identifier alias where supported.
- [ ] Add narrow event delivery in `src/core/DmSocket.ts` alongside the existing message and acknowledgement handling. Register callbacks before subscribing and dispose of them when the conversation closes. Do not create another connection or rely on the home socket for subscribed DM events.
- [ ] In `src/state/conversation.ts` reconcile history, mutation responses and socket events by message and emoji. A different actor must never flip the viewer’s selected state. Deduplicate echoes, honor deletions and discard pending data after access loss. Coalesce ambiguous updates without automatic people requests.

### 5. Build the DM sheet · mobile UI owner, after 3, integrate with 4

- [ ] Add a focused sheet suite alongside `dmFriendsUi.test.tsx`. Test opens, rapid selection changes, two people pages, historical emoji overflow, retry, throttling, removal of the active emoji, a deleted message and closure before a result resolves.
- [ ] Update `src/ui/Chat.tsx` and add a small reaction sheet beside it using `src/ui/GroupInfoSheet.tsx` as a platform pattern. Render a visible action and independent chip buttons only on supported messages. Provide **Select an emoji to see who reacted**, **Load more**, **More emoji**, **Retry** and explicit dismissal. Do not introduce a general picker.
- [ ] Scope list state to the open sheet. Verify zero people requests on open, one for the chosen emoji and no accidental toggle from inspection. Test account changes, Back, swipe dismissal, focus return, large text, shipped themes and reduced motion.

### 6. Verify both platforms and document rollout · QA and release owners, after 2–5

Run from the repository root with its existing dependency checks and toolchain.

```sh
npm run typecheck
npm run lint
npm test -- --runInBand core.test concordApiDmFriends dmService realtimeBridge dmFriendsUi dmPreviewCache wsEvents conversation
npm test -- --runInBand
```

- [ ] Run the repository’s iOS and Android builds on designated test devices or simulators. Verify discovery, list completion, deferred order, sheet behavior, VoiceOver and TalkBack using synthetic accounts. Record build ID, OS, device class and server revision. Do not mark a platform covered by the other platform’s result.
- [ ] Exercise the new client with a legacy server, an older client with a transitional server and the new client with paging enabled. Include Stable, previous minor and active Pilot where supported. Restart against a confirmed older server to verify rollback discards old continuations and hides the new controls.
- [ ] Measure first and complete list requests, response bytes, throttles, decode time and peak memory on matching small, near-limit and overflow fixtures. Record any untested pairing separately. No names, raw response content or cursors in evidence.
- [ ] Update `README.md`, `docs/architecture.md` and the relevant user and test guidance to describe support precisely. Include frontend review for UI, E2EE review for protocol files, test and documentation review and applicable CI. Verify no native custody changes. Deliver build and compatibility evidence separately from release approval.
