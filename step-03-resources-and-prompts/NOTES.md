# Step 03 notes: Resources and Prompts: The Other Two MCP Primitives

Live server: https://learn-mcp-step-03.asadbukhari65813.workers.dev/mcp
Route: <Semester edition / On my own / FDE Hackathon>
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

This step keeps the step 2 notes server and adds:

- a `note://{id}` resource template: `resources/list` lists each note with its URI, title and category, and `resources/read` returns the note as Markdown text
- a `resources/list_changed` notification when a note is created or deleted, sent through `handler.notify.resourcesChanged()` to clients with an open `subscriptions/listen` stream
- one prompt, `summarize_notes`, with an optional `tag` argument, so a user can ask for a summary of all notes or of notes matching a tag

The prompt tells the model to use the notes tools and resources: call `list_notes` to find note IDs and titles, read each relevant `note://{id}` resource (or call `get_note` when a client does not expose resources), then group the notes into themes, decisions and follow-ups without inventing notes.

Run it locally from this folder:

```powershell
npm install
npm run dev         # http://localhost:5173/mcp
```

Check it with:

```powershell
npm run typecheck
npm test
```

Deploy only when ready:

```powershell
npm run deploy
```

## My decisions

- **Tag matching:** notes have a `category` field but no separate tag field, so the optional `tag` is free text and the prompt tells the model to match it against note titles, bodies and categories. If no notes match, the model should say so rather than invent a summary.
- **Notification scope:** `createMcpHandler` keeps an in-memory event bus per handler instance, so the list-changed notification reaches open `subscriptions/listen` streams on the same handler and is only a hint to re-list resources. Cross-isolate fan-out can come later with Durable Objects or Queues.
- **Missing resources:** an invalid or missing note ID returns JSON-RPC error `-32602` (`ResourceNotFoundError`), not an empty `contents` array.

## Why MCP prompts are rarely used, and how skills over MCP differ

MCP prompts are still part of the 2026-07-28 specification and are not deprecated, but few servers use them today. A prompt is user-controlled: the host app shows it in a menu or slash-command list, the user chooses it and fills in its arguments, and `prompts/get` returns the finished messages for that turn. That makes prompts useful for a deliberate, repeatable task, but it depends on each client surfacing prompts well and on the user remembering to pick one. Client menus and support differ, and a prompt does no work until the user chooses it. MCP's maintainers say prompts have mostly fallen out of use, and this bootcamp keeps step 3's prompt small and moves the modern version of reusable procedural knowledge to **skills served over MCP** in step 10.

A skill over MCP is packaged know-how (instructions plus optional resources) served from the server as `skill://` resources under the Skills extension. The differences are:

- **Who picks it:** a prompt is picked by the person from the client's menu. A skill is something the model chooses and loads when it recognises that the task needs it, and the client can ask the user to approve the skill before loading its instructions because it steers the model.
- **When it loads:** a prompt is returned when the user selects it, and its messages are put into the chat. A skill uses progressive disclosure: the client initially sees short metadata such as its name and description, and the full instructions (and any referenced resources) load only when they are needed. That keeps everyday context small.
- **Why it works better across clients:** a skill carries its own description and is discovered and loaded through the Skills extension, so a supporting client can bring it in at the moment the task calls for it instead of relying on a client-specific slash menu or the user remembering a command. Because the skill lives on the MCP server and is updated there, every connected client gets the same current playbook without users installing anything, and an authenticated server can even serve a different skill for each company. Skills are an optional extension, though: clients that do not support it must still be able to do the job with the server's tools.

## Tool, resource or prompt?

I reviewed every feature the server exposes. The split matches who decides to use it: the model chooses tools, the app or user chooses resources, and the user chooses prompts.

| Feature | Primitive | Why it belongs there |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to browse notes and supplies paging arguments (`limit`, `cursor`). It returns structured notes for the model to reason over, while `resources/list` returns only resource metadata for the host to display. |
| `get_note` | Tool | The model decides when it needs one note's full structured record by UUID. It overlaps with `note://{id}`, but keeping it gives the model a path to the same data in clients that do not expose resources. |
| `create_note` | Tool | It changes state, so it cannot be a read-only resource or a prompt template. The model calls it when the user asks to save a note, and its annotations say it is not destructive. |
| `delete_note` | Tool | It removes state and is destructive, so it needs to be a tool with `destructiveHint`. A resource must stay read-only, and a prompt only returns messages; neither can perform the deletion. |
| `note://{id}` resource template with `resources/list` and `resources/read` | Resource | A note is read-only data at a stable URI that a person or host can attach to a conversation. The template covers all notes without listing every body, and `resources/read` returns the Markdown text. |
| `resources/list_changed` notification | Resource support | It tells clients subscribed to resource changes that the resource list changed after a note is created or deleted. It is part of the resource lifecycle, not a separate tool or prompt. |
| `summarize_notes` | Prompt | It is a named message template the user chooses, with an optional tag argument, and it returns instructions for the model to carry out in the chat. The server does not summarize anything itself. |

`src/bad-tool.ts` is not part of the running server: `registerBadTool` is never called. It stays as the step 2 negative example of a vague, do-everything tool.

### What should move

- **Keep the tools and the note resource where they are.** Writes must stay tools because resources are read-only and prompts only return messages. The note resource is the right home for attachable note text. Keep `get_note` as a fallback for clients that do not surface resources; if client support were guaranteed, it could shrink to a thin convenience over the same read helper, but removing it would make the model's path to a note depend on host support.
- **Keep `list_notes` as a tool.** Moving the list into a resource would hand the choice of when to browse to the host, but the model needs to search for an ID during a turn. The resource list should stay lightweight metadata; the full structured list belongs in the tool.
- **Move the reusable procedure in `summarize_notes` to a skill over MCP when step 10 arrives.** The prompt is useful here to demonstrate the third primitive, and the optional tag is a reasonable user-started shortcut. In a production server, "how to summarize notes with these tools and resources" is procedurally reusable knowledge the model should load when a task needs it, rather than a command the user has to find in a menu. That is exactly the job skills were added to do. Keep the prompt only if users still want a deliberate menu entry; otherwise let the skill carry the instructions.

No code needs to move in this step.

## Practice

Practice: <fill in your answers before checking the key>

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
