# Worker closing: No deposit and Undo closing — verification evidence

Disposable stack: `rcss-s14-internal-closeundo-20261124-r3` (guarded provisioning, PostgreSQL 17.11, loopback only, never a
protected environment). The new migration `20261125100000_luna_worker_undo_closing.sql` was applied to it by hand.

## pgTAP (rolled back)
* `565_luna_worker_undo_closing.test.sql`: 77/77.
* Regression on the same stack: 10 (69/69), 130 (32/32, manifest lists the three new functions), 240 (27/27), 270 (70/70),
  360 (28/28), 380 (43/43, still proves a Worker cannot use the Owner resume), 453 (19/19), 564 (13/13).

## Concurrency (committed fixtures, parallel sessions; `concurrency-races.sh`)
| Race | Outcome |
| --- | --- |
| A. undo holds the lock, a cash count arrives | count waited ~2.9 s, then `session_not_closing` (needs_attention); 0 counts; session ACTIVE |
| B. a cash count holds the lock, undo arrives | undo waited ~3.2 s, then `closing_has_cash_count`; 1 count kept; session CLOSING |
| C. undo holds the lock, close arrives | close waited ~2.9 s, then `illegal_transition`; session ACTIVE |
| D. close holds the lock, undo arrives | undo waited ~3.0 s, then `closing_completed`; session CLOSED |
| E. two simultaneous undos | `undone` + `replayed`; exactly one closing→active history row |

## Not exercised on the CEO preview
The preview database does not have the new migration (not applied: no authorization this session). The browser screenshots
therefore use the real preview for reads and stub only `worker_closing_status_v1` / `worker_undo_closing_v1`.
