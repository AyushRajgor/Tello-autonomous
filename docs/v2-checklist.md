# V2 simulator and Live checklist

## Start in simulation

Use the new branch and a Python 3.12 environment. From the project root in Windows PowerShell, run the following with the drone disconnected.

```powershell
git fetch origin
git switch codex/v2-flight-console
if (!(Test-Path .\venv\Scripts\python.exe)) { py -3.12 -m venv venv }
.\venv\Scripts\python.exe -m pip install -r requirements.txt
Push-Location dashboard\frontend
npm ci
npm run build
Pop-Location
.\venv\Scripts\python.exe main.py --simulate --dashboard
```

Open [localhost:8080](http://localhost:8080) and verify **Simulator**. With no Gemini key the app shows **Manual only**. A configured key starts Gemini Live even in simulation. The aircraft illustration is a static reference and never goes to a model.

1. Select **Take off**, move forward 50 cm, turn 90°, then move forward again. Verify that **Flight map** shows a right angle. The map uses estimated positions relative to takeoff.
2. Click **Stop**. Verify the hold banner stays visible after entering `status`. Exact dashboard queries `battery`, `heading`, `altitude` and `status` use cached telemetry. They never send a request to Gemini or lift a hold.
3. Click **Land** and verify the simulator reports Landed. Check the second confirmation for Emergency stop in simulation only. On hardware this command cuts the motors.

## Check Gemini without connecting a drone

Stop the server. Set `GEMINI_API_KEY` locally in the ignored `.env` file. Keep existing settings if the file already exists. Use a webcam looking at a non-sensitive scene. Audio and images can be sent to Google when AI is enabled. Hiding the browser feed does not disable Live video input.

```powershell
.\venv\Scripts\python.exe main.py --simulate --webcam --dashboard
```

1. Verify the Live session in the server log and the webcam picture. Try **Observe** with an operator hold active. The hold should remain. If Gemini fails to connect, check key permissions, available models and quota. The dashboard mode label alone cannot verify a working session.
2. Choose **Check frame** to submit one fresh JPEG to Decision 2. Check the mission log for visibility, possible obstruction and elapsed time. Repeat with a covered lens and a nearby object. The result is advisory. It cannot establish distance or safe clearance. The check never commands flight. No automatic provider fallback sends the image elsewhere.
3. Use headphones. Click the microphone, say “Describe the room in one sentence”, then click again. Listen on the computer running Python and check for a clipped final syllable. Browser audio requires localhost or HTTPS. On Linux, sounddevice may require the system PortAudio library. With no AudioWorklet, the browser uses 512-sample buffers and cannot flush a partial final buffer.
4. Try “Take off and hover” in **simulation**, interrupt with Stop and check the hold. Land. Repeat several short questions and tool turns. Under **Systems**, compare the median (p50) and high end (p95) for the first response and first tool request. Get at least 20 samples of each before interpreting p95. Refresh to start a new measurement window.
5. For a planner comparison use `--simulate --webcam --dashboard --legacy-agent`. Test the same prompts with the default Flash model, then set `GEMINI_REASONING_MODEL=gemini-helium` and restart. Compare traces, task completion, safety refusals and cost. Remove the override to revert. This switch does not affect Live.

## What was measured offline

| Probe | Previous median | New median | Sample |
|---|---:|---:|---|
| Dashboard STOP acknowledgement behind a 120 ms camera read | 121.46 ms | 1.80 ms | 10 in-process simulated commands per version |
| Server push-to-talk release to a fake session | 300.67 ms | 0.06 ms | 10 releases per version |
| Live JPEG preparation | 17.77 ms | 4.11 ms | 100 synthetic RGB frames per path |

Run `python -m scripts.latency_check` for the local command and release probes and `python -m scripts.bench_camera` for the [DJITelloPy camera comparison](dji.md). Results depend on load and hardware. The browser sends 20 ms PCM blocks and flushes before release. Six silent Chromium trials took 1.1–9.6 ms to flush. These measurements exclude real microphone capture, network inference, the aircraft and radio latency.

The dashboard keeps the most recent 50 samples per metric in memory across connected operators on the same server. Timestamps start at the server's text send or voice activity end. A response is the first audio or output transcript. A tool request is the first model function call, before the aircraft executes it. These are separate distributions. They exclude device playback and may include earlier tool execution before spoken output. Decision 2 reports its own call duration in the log.

## Hardware remains unverified

Before any flight, check both networks, battery, camera orientation, telemetry, loss-of-link behavior and firmware support with the drone grounded. Use a controlled clear space for supervised validation. STOP requests hover and some firmware can finish the current motion. Do not rely on the vision model or estimated map for collision avoidance. See [safety](safety.md).

## Model references

- [Gemini Live 1 migration](https://aistudio.google.com/docs/models/gemini-live-1#upgrade-bidi) and [blocking tools](https://aistudio.google.com/docs/live-api/tools). The default thinking mode supports blocking calls.
- [Decisions API](https://aistudio.google.com/docs/decisions-api) for parallel questions on one image.
- [Gemini model releases](https://aistudio.google.com/docs/changelog) and [pricing](https://aistudio.google.com/docs/pricing). Confirm availability and billing for your project before use.
