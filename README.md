# PixelCraft mc

An unofficial third-party **Minecraft: Java Edition** launcher for Windows, built with Electron.

> PixelCraft mc is not affiliated with, endorsed by, or sponsored by Mojang AB or Microsoft Corporation.
> "Minecraft" is a trademark of Mojang AB. This project does not redistribute any Minecraft game files.

***

## What it does

- **Versions & mod loaders** — install and launch Minecraft: Java Edition versions with Fabric, Forge, NeoForge or Quilt, using the official version manifests, libraries and assets.
- **Modpacks** — import `.mrpack` (Modrinth) and CurseForge (`manifest.json`) modpacks, pick the pack version you want, and retry any failed downloads later.
- **Resource center** — search and install mods, resource packs, shader packs and data packs from Modrinth and CurseForge, with version selection and required-dependency resolution.
- **Instances** — multiple game directories, version isolation, per-instance memory and JVM settings.
- **Accounts** — Microsoft account sign-in (browser-based OAuth 2.0 with a loopback redirect, plus device code as a fallback), Yggdrasil skin-site accounts (LittleSkin, Ely.by, custom), and offline profiles.
- **Skins** — view the current skin and capes, switch capes, upload a skin you own, and manage a local skin library.
- **Extras** — world backups and screenshots, mod update checks, and LAN/online play helpers (Terracotta / EasyTier).

## Game service APIs used

Only the standard, documented flows are used:

1. **Sign-in** — Microsoft identity platform (authorization code with `http://localhost` loopback redirect, and device code as a fallback), then Xbox Live and XSTS token exchange.
2. **Minecraft services** — `POST /authentication/login_with_xbox` to obtain a Minecraft access token, and `GET /minecraft/profile` to read the player's name, UUID, skin and capes.
3. **Skin management** — `POST /minecraft/profile/skins`, `DELETE /minecraft/profile/skins/active`, `PUT /minecraft/profile/capes/active`, `DELETE /minecraft/profile/capes/active`.

No other game service APIs are used. There is no automated account creation, no scraping, and no bulk or automated requests.

## Privacy & data handling

- The launcher has **no backend service** and collects **no analytics or telemetry**.
- Access tokens and account data are stored **locally on the user's machine** and encrypted with the operating system credential store. They are never sent to any third-party server.
- Users can sign out and delete all stored tokens at any time.
- The launcher downloads game files only from Mojang's official endpoints and their mirrors, and downloads mods from Modrinth and CurseForge. The user's IP address is necessarily visible to those services when downloading.

## Compliance

- The game is only ever launched with the user's own account. Authentication is never bypassed.
- No Minecraft game files are redistributed by this project.
- The application name and branding do not imply official endorsement.
- This project follows the Minecraft EULA and the Minecraft Usage Guidelines.

## Contact

- Email: 1260326894@qq.com
- Issues and questions: please use this repository's issue tracker.

