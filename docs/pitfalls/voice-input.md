# Pitfalls: Voice input

How each rule in CLAUDE.md's "Voice input" section was found: the incident, the user's words,
what was measured and what was tried. CLAUDE.md keeps the rule and its reason; when a rule
changes, change both.

- **Speech is written out on this server, never by a browser service.** Web Speech API sends audio to Google/Microsoft and doesn't work in Electron; the lab keeps such data on-premises (MeetingRecorder exists for that reason). The browser records (MediaRecorder, Opus) and `/api/transcribe` hands the file to a local Whisper worker.
- **Run the worker with `-I` in its own Python.** faster-whisper lives in a conda env, not the backend venv; started as a script from `backend/`, the folder's `config.py`/`models.py` would shadow its imports. It speaks JSON lines; library prints are moved to stderr so they can't corrupt the protocol.
- **Keep one worker loaded, stop it when idle.** Loading large-v3-turbo takes ~8 s, a short clip then ~0.3 s; recording start calls `/api/transcribe/warm`, so the load happens while the user speaks. After 10 idle minutes the process exits and the shared GPU gets its ~1.6 GB back; it picks the GPU with the most free memory (CPU int8 if CUDA fails). A dead or stuck worker is replaced on the next request.
- **The microphone needs a secure page.** `getUserMedia` is undefined over plain-HTTP LAN; the button explains instead of failing silently. The desktop app grants audio capture to its own page's origin only — web tabs (other sessions) keep every permission denied.
- **Phones have no 🎤 button.** Their keyboards already dictate into the input card.
