# sunbird-plugins

Plugins ported to Sunbird / Phoenix (OpenCord Revived) from BetterDiscord, Vencord and Equicord.

Ported by **Mr2Fast** and **Qwen4**.

## Plugins

| Plugin | Ported from | Original version | Original author | Status |
| --- | --- | --- | --- | --- |
| better-chat-names.js | BetterChatNames | v1.9.3 | Break-Ben | ✓ Working |
| better-mutual-servers.js | BetterMutualServers | none | EquicordDevs.Z1xus | Needs work |
| better-search.js | BetterSearch | none | theo | Needs work |
| better-upload-button.js | BetterUploadButton | none | Devs.fawn, Devs.Ven | Needs work |
| direct-file-download.js | DirectFileDownload | none | imnotplayinginreallife | Needs work |
| discord-free-emojis.js | FreeEmojis | v1.11.3 | An0 & EpicGazel | ✓ Working |
| duplicate-category.js | DuplicateCategory | none | lethied | Needs work |
| expressionManager.js | expressionManager + ExpressionCloner | v0.0.1 | Ven, Nuckyz, scattagain, sadan & Narukami | Needs work |
| fix-codeblock-gap.js | FixCodeblockGap | none | Grzesiek11 | Needs work |
| ghosted.js | Ghosted | none | vei, sadan, justjxke, iamme | ✓ Working |
| image-utilities.js | ImageUtilities | v5.7.2 | DevilBro | Needs work |
| jump-to-top.js | JumpToTop | none | Devs.Kaerion | Needs work |
| message-link-embeds.js | MessageLinkEmbeds | none | TheSun, Ven, RyanCaoDev | Needs work |
| message-logger-enhanced.js | MessageLoggerEnhanced | none | Devs.Aria, EquicordDevs.keircn | Needs work |
| mini-chat.js | MiniChat | v0.8.9 | Snues | Needs work |
| new-plugins-manager.js | NewPluginsManager | none | Sqaaakoi | Needs work |
| no-onboarding-delay.js | NoOnboardingDelay | none | Devs.nekohaxx | Needs work |
| no-system-badge.js | NoSystemBadge | none | rushii | Needs work |
| open-in-app.js | OpenInApp | none | Ven, surgedevs | Needs work |
| picture-in-picture.js | PictureInPicture | none | Lumap | Needs work |
| preview-message.js | PreviewMessage | none | Aria | Needs work |
| search-fix.js | SearchFix | none | EquicordDevs.Jaxx | Needs work |
| show-all-message-buttons.js | ShowAllMessageButtons | none | Nuckyz | Needs work |
| show-hidden-channels.js | ShowHiddenChannels | none | Devs.BigDuck, Devs.AverageReactEnjoyer, Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini, EquicordDevs.Oggetto | Needs work |
| show-hidden-things.js | ShowHiddenThings | none | Devs.Dolfies | Needs work |
| spotify-title-display.js | SpotifyTitleDisplay | v1.1.2 | Sewsho | Needs work |
| staff-tag.js | StaffTag | v1.7.4 | DevilBro | Needs work |
| uncompressed-images.js | Uncompressed Images | v4.00 | Knew | Needs work |
| voice-message-transcriber.js | VoiceMessageTranscriber | none | TheSun, EquicordDevs.tt | Needs work |
| who-reacted.js | WhoReacted | none | Ven, KannaDev, newwares, paige, BioTomateDE | Needs work |
| whos-watching.js | WhosWatching | none | EquicordDevs.Fres, Devs.thororen | ✓ Working |

## Runtime

- Sunbird (Phoenix). JS plugins load from `%LOCALAPPDATA%\DiscordPhoenix\sunbird\plugins`.
- Plugins use the typed `phoenix` API on the QuickJS runtime.
- Some ports are best-effort: anything needing browser-only APIs or native libraries is stubbed or skipped, and each file header documents what was dropped.