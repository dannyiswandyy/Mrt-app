# MRT Spotter public distribution

This repository is solely for signed public releases, verified website deployment, public documentation and issue reporting. Full app source, development previews, private build instructions, signing material, and debug artifacts belong in the private development repository.

- Preserve package identity and compatibility with existing installations and spotting data.
- Promote only a verified private production artifact through release/production-request.json after explicit release authorization.
- Preserve the public APK download, version metadata and existing website refresh pipeline.
- Never commit development HTML, app engines, archived build configuration, private credentials or signing keys here.
- Public browser assets are inherently inspectable; never rely on client obfuscation for credential security.
- Do not merge historical source branches into this distribution repository.

- Do not commit raw GTFS tables or processed timetable snapshots in public Git history. Verified runtime release assets are a separate distribution boundary: publish only the data required by the approved application, and treat all client-delivered data as recoverable. Keep private-channel build artifacts out of this repository.
