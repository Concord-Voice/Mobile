# Paged DM conversations and reaction details

[Mobile #230](https://github.com/Concord-Voice/Mobile/issues/230) · [Implementation plan](../plans/2026-12-26-230-dm-collection-pages.md) · 26 December 2026

Design for review against [fbe86d2bb](https://github.com/Concord-Voice/Mobile/commit/fbe86d2bb1d97a8e9a3728fde0e46ae25a75a530) and the [collection API at 132db660a](https://github.com/Concord-Voice/Self-Hosted/blob/132db660a1a02ec44c7f2f4e51157f0da0df252b/docs/superpowers/specs/2026-12-26-181-collection-pagination-design.md).

## User outcome and scope

A person who belongs to many conversations can reach every visible thread on iOS and Android. A large preview no longer makes a recent conversation look empty or old. For messages with reactions, show the count and the viewer’s own state. A deliberate **View reactions** action opens an accessible sheet for one emoji at a time.

The scope is the existing DM experience, including direct, group and personal threads where the server supports the operation. Keep existing behavior on older servers. Do not add channel chat, moderation, group administration, a general emoji picker or new group-size or membership rules. Keep encryption, decryption, key handling and native custody unchanged under [ADR 0047](../../adr/0047-mobile-client-framework-and-native-boundaries.md).

## Connection and request contract

[ConcordApi](../../../src/core/ConcordApi.ts) owns the selected origin, API base, request timeout and session recovery. Use a same-origin public `GET /api/v1/server/capabilities` probe for `features.collectionPagesV1`. Avoid attaching session credentials to the public probe. The existing authenticated header builder attaches credentials by default, so use an explicit public request path with the same origin, timeout and cancellation constraints. Never clear the current session to perform discovery. Coalesce concurrent requests. Keep the decision in memory for the active connection, refresh on reconnect or server change, and do not persist the response.

| Evidence | Selected behavior |
| --- | --- |
| Valid capabilities, flag true | Use negotiated collection pages and reaction summaries. |
| Confirmed old endpoint absent or valid features with flag missing or false | Use the current unpaged DM response. Keep the new reaction UI hidden. |
| Timeout, throttling, malformed data or unexpected response shape | Preserve the last authorized result, indicate refresh failure and offer retry. Do not infer lack of support or splice two response formats. |
| Sign-out, switched API instance, auth generation change or lost access | Cancel scheduled and active work, clear affected data immediately and refuse late results. Same-login token rotation alone is not an account change. |

Use existing authenticated transport and recovery rules for conversations, history and reactions. Propagate cancellation to the existing timeout controller and check scope again after every await. Encode each opaque cursor and exact emoji value once. The current React Native URL implementation does not support every browser query-builder method. Keep raw tokens, names, message text and response bodies out of diagnostics.

## Ordered conversation snapshots

Both `conversations()` and `listDmConversations()` share one reader for `GET /dm/conversations` under the API base. Preserve their distinct result types. The active [DM service](../../../src/services/dmService.ts) uses the richer model. A refresh spans a single API instance, auth generation and request generation. Coalesce startup, tab and reconnect requests with matching scope.

1. Capture the current change sequence and start a private staged list. On a supporting server use `page=v1` and the returned `cursor`. Validate `conversations` and `next_cursor` before mapping. The server defaults to 50 and permits up to 100. Its 256 KiB byte budget can end a page early. Explicit null is the only negotiated terminal marker.
2. Collect unique IDs in server order. Require progress and reject malformed or repeated continuations. Do not treat an unexpected response as an empty snapshot. Keep the previous authorized list visible while refresh is pending. Authoritative replacement occurs only after full traversal, so a later-page failure cannot remove an accessible conversation.
3. Reconcile events received since the read began using the current per-ID change checks. Apply confirmed hide, leave, deletion and access loss immediately and prevent stale staged results from restoring removed rows. Preserve newer unread, call, invitation and participant state. Coalesce a follow-up refresh if activity changed ordering during traversal.
4. On transient failure retry the same page only while the saved traversal is current. Honor `Retry-After` on 429. On `400 invalid_page` during continuation, discard the partial result and restart once from page one. Further invalidation requires an explicit retry. Do not let unattended reconnects create a tight retry loop.

**Why preserve server order?** A thread created in January can receive the newest message today. The server can set `last_message_deferred=true` and omit the preview without supplying another latest-activity timestamp. Sorting by creation date would move it below quieter conversations. Preserve the server’s order in the negotiated path through both [the store](../../../src/stores/dmStore.ts) and [the list UI](../../../src/ui/MessagesTab.tsx). Keep the legacy sorting path intact. Show “Open to view latest message” when deferred. Preserve the real empty conversation hint for genuinely empty threads. Read intact history on open through the usual authorized path. Do not generate a history request for each row or claim a stale preview is current.

## Message reactions and live events

Carry `reactions` and optional `reactions_next_cursor` through `dmMessages`, `dmHistory`, `DmEncrypted` and `ChatLine`. Negotiate `reaction_summary=v1` independently of message history controls. Preserve ordinary message filtering, order, attachment handling and existing content processing. Keep reaction metadata outside the message body. Each chip needs the exact `emoji`, `count`, `me` and any `custom_emoji` metadata. A legacy `users` array may be present, but it is never needed to render a negotiated chip.

| Action | Contract and behavior |
| --- | --- |
| Tap a message chip | PUT `/messages/{id}/reactions?reaction_summary=v1` with `{emoji}`. Serialize repeated taps on that chip. Use `action` and optional `reaction`. Refresh on ambiguous completion rather than toggling a second time. |
| Open **View reactions** | Use a visible entry on a message with reactions. Show counts and “Select an emoji to see who reacted”. Opening the sheet requests zero people. |
| Select an emoji | GET `/messages/{id}/reactions` with `page=v1`, `view=users` and one exact `emoji`. Render eligible `users` by user ID with display name or username fallback. This never writes a reaction. |
| Load more or change emoji | Continue the selected people cursor with the same filter. **More emoji** uses the symbol cursor on the same route without a people filter, up to 20 symbols per page. Never auto-fetch the people behind each chip. |
| Close, revoke or delete | Discard sheet-local people and cursors. Ignore any later result for the old scope. Restore focus to the trigger when available, otherwise a surviving message control. |

At the 20-symbol limit keep existing symbols usable. A `409 collection_limit` must not disable the entire reaction row. Preserve historical overflow. Use the API’s shared GET budget of 30 requests per minute responsibly. Suppress duplicate taps, reuse pages only while open, honor throttling, and show an inline retry preserving already authorized rows. Scope every result to the current API, generation, conversation, message, emoji and selection generation.

The [active conversation](../../../src/state/conversation.ts) subscribes through [DmSocket](../../../src/core/DmSocket.ts) before loading history. This subscription is where DM reaction events belong. The home connection and list refresh bridge do not replace it. Reuse existing frame validation in [wsEvents](../../../src/protocol/wsEvents.ts). Preserve `conversation_id` and check the compatibility `channel_id` alias. Ignore mismatched scopes and malformed frames. Preserve send acknowledgements and existing message handling. No additional socket is needed.

Apply `message_reaction_added` and `message_reaction_removed` by message and exact symbol. Buffer or reconcile updates that precede history completion so older history cannot undo the event. The server sends a [shared aggregate](https://github.com/Concord-Voice/Self-Hosted/blob/132db660a1a02ec44c7f2f4e51157f0da0df252b/services/control-plane/internal/messages/reactions.go#L550-L558). Never adopt a shared `me` as the viewer’s own. Use the self actor or a viewer-specific response. Avoid double incrementing an absolute count on socket echo. When a summary is absent, stale or ambiguous, coalesce a bounded read to reconcile. Honor deletion and loss of access before any later reply.

## Presentation and accessibility

Reuse existing sheet patterns, theme colors and typography. Keep the selected emoji distinct from whether the viewer has reacted. Announce count, current-user state, selection, loading, empty and error states. Support large text, touch, screen readers, reduced motion, explicit close, platform Back and dismissal gestures. Keep focus inside the open sheet. Changing emoji clears the previous list before any new names appear. If a live update removes the selected emoji, return to the unselected state.

## Mandatory acceptance criteria

- [ ] Both reader projections and initial, reconnect and foreground refresh paths preserve authorized completeness, server order and correct deferred previews. No eager per-row fetches.
- [ ] A changing account, hide, leave or deletion cannot be reversed by stale history or pages. A failed continuation preserves the remaining authorized snapshot.
- [ ] History, live updates, toggle, historical overflow and selected-emoji inspection agree. No requests for names before selection or names left visible after dismissal.
- [ ] Demonstrate keyboard or assistive focus, VoiceOver and TalkBack on specified builds. Record iOS and Android independently, including any unavailable coverage. Run repository checks and applicable protocol, frontend and documentation reviews.
- [ ] Record aggregate first and full load results with version and platform pairing. A successful Jest suite alone cannot establish supported-client compatibility.
