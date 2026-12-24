# Dashboard UI review and roadmap

![TelloAI dashboard, light theme](images/dashboard-light.png)

![TelloAI dashboard, dark theme](images/dashboard-dark.png)

## What was wrong with the previous console

I ran the old console in simulation and screenshotted it at 1440×900 and 390×844.

| Problem | Why it mattered |
|---|---|
| On phones, the camera view collapsed to zero height. | The most important panel disappeared completely. |
| The header STOP for narrow screens was pushed off-screen by the badges. | On a phone, the only quick STOP was out of reach. |
| Telemetry was eight plain number tiles. | Position, heading and the geofence are spatial. Numbers like "0, 50, 80" don't tell an operator where the drone is or how close it is to the 8 m fence. |
| The `T+` clock counted time since the page loaded. | It looked like flight time but wasn't. |
| The flight pad had no climb or descend, and step sizes were fixed. | Altitude could only be changed through the AI. |
| Takeoff stayed enabled while airborne. Land and Takeoff were in different panels. | The controls didn't reflect what the drone was doing. |
| The chat was squeezed into a tab at the bottom of the side panel, and tool calls were in a separate tab. | Talking to the AI is the main way to fly, and the operator couldn't see what the AI *did* next to what it *said*. |
| There was no sign that the AI was busy after a command was sent. | Operators re-send commands, which queues duplicate moves. |
| The empty states said "Awaiting command stream". | They didn't tell a new user how to start. |

## Current console

The desktop layout keeps the camera, telemetry and mission log in one column beside a scrolling control rail. STOP and Land stay available as the rail scrolls. Phones have a fixed safety bar. Light is the default, with dark and system settings available. The operator can switch from the camera or the simulator illustration to a larger flight map. The illustration is generated artwork, never a camera input.

The two directional pads use the selected distance and rotation. Emergency stop requires a second confirmation. **Systems** shows the last 50 Live response and tool-request timings. See [the simulator checks](v2-checklist.md) for a walkthrough.

## What to build next (highest value first)

1. **Keyboard flying (WASD / arrows + R/F for climb/descend).** The legacy pygame controller had this. It needs a "hold to arm" or focus mode so a stray key never moves the drone, and it must follow the same "ignore while typing" rules as Space/Esc.
2. **Show what the AI sees.** `search_for_object` already returns `found`, `location_in_frame` (left / center / right) and `confidence`. Sending that as a `detection` message and highlighting that third of the camera view makes "find a person" visible, not just narrated. Real bounding boxes would come next: Gemini can return `box_2d`, but the vision prompts don't ask for it yet.
3. **AI plan preview.** Before a multi-step move, show the planned path as a ghost line on the map, with Approve / Cancel. This turns the AI from "acts, then explains" into "proposes, then acts", which is the biggest safety and UX upgrade available.
4. **Expose `features/search.py` as a "Find…" mission.** It's already a working, safety-checked object search. A mission card (target, search radius, progress on the map) makes it a one-click feature.
5. **Waypoints by clicking the map.** Click to queue relative moves. The server already projects moves for the geofence check, so it can reject a waypoint before flying it.
6. **Flight replay.** Traces, tool calls and the trail are already recorded. A scrubber that replays a session (map + log + frames) is very useful for debugging the AI.
7. **Charts.** Battery and altitude over time in the Systems tab, with the warn and critical bands marked.
8. **Installable PWA + a tablet layout.** Phones and tablets are the natural controllers in the field. A manifest, a wake lock while flying, and bigger touch targets would make the tablet the primary controller.
9. **Live-mode voice.** Gemini Live already transcribes both sides, but the server sends each transcript only when the turn ends. Streaming partial transcripts would let you watch your words land while you talk, and the AI's reply could show a speaking indicator.

## How much more potential is there?

There's a lot. The backend is the hard part, and it's already strong: safety limits enforced in code, an operator hold, a watchdog, tracing, simulation, and a vision pipeline. Until now the UI showed only a small slice of that. The redesign shows *where the drone is* and *what the AI is doing*, in a calm interface that holds up in daylight and dark rooms.

The next level is showing *what the AI intends* (plan preview, detection overlays). That's what turns this from a remote control with a chatbot into a supervised autonomy console. Items 2–4 above need only small backend changes, because the search routine, the vision calls and the move projection already exist.
