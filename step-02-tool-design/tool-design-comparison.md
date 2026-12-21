# Comparing note-listing tools

The production `list_notes` tool and the demonstration `do_stuff` tool both
retrieve notes from KV. The demonstration is in `src/bad-tool.ts` and is
not registered by the deployed server.

| Feature | `do_stuff` | `list_notes` |
| --- | --- | --- |
| Name | Gives no clue about notes | Matches requests to list notes |
| Description | None | Explains when to browse notes and how to continue |
| Inputs | Optional, unexplained `value` | Bounded `limit` and documented `cursor` |
| Behavior | Ignores `value` | Uses the supplied pagination arguments |

When a user asks to see their notes, the model can match that request to
`list_notes` from its name and description. Its schema also shows which
arguments to supply. With `do_stuff`, the model has little information to
choose it or construct a useful call. This makes correct selection more
likely for the well-designed tool. No selection rate has been measured here.
