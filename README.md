# sunbird-plugins

Plugins ported to Sunbird / Phoenix (OpenCord Revived) from BetterDiscord, Vencord and Equicord.

Ported by **Mr2Fast** and **Qwen4**.

## Plugins

Status reflects live use on the current Sunbird build.

### ✓ Working

| Plugin | Ported from | Original version | Original author |
| --- | --- | --- | --- |
| [better-chat-names.js](better-chat-names.js) | BetterChatNames | v1.9.3 | Break-Ben |
| [discord-free-emojis.js](discord-free-emojis.js) | FreeEmojis | v1.11.3 | An0 & EpicGazel |
| [emoji-spam.js](emoji-spam.js) | None | v1.0.0 | sunbird-plugins |
| [ghosted.js](ghosted.js) | Ghosted | none | vei, sadan, justjxke, iamme |
| [whos-watching.js](whos-watching.js) | WhosWatching | none | EquicordDevs.Fres, Devs.thororen |

### Needs work

| Plugin | Ported from | Original version | Original author |
| --- | --- | --- | --- |
| [better-mutual-servers.js](better-mutual-servers.js) | BetterMutualServers | none | EquicordDevs.Z1xus |
| [better-search.js](better-search.js) | BetterSearch | none | theo |
| [better-upload-button.js](better-upload-button.js) | BetterUploadButton | none | Devs.fawn, Devs.Ven |
| [direct-file-download.js](direct-file-download.js) | DirectFileDownload | none | imnotplayinginreallife |
| [duplicate-category.js](duplicate-category.js) | DuplicateCategory | none | lethied |
| [expressionManager.js](expressionManager.js) | expressionManager + ExpressionCloner | v0.0.1 | Ven, Nuckyz, scattagain, sadan & Narukami |
| [fix-codeblock-gap.js](fix-codeblock-gap.js) | FixCodeblockGap | none | Grzesiek11 |
| [image-utilities.js](image-utilities.js) | ImageUtilities | v5.7.2 | DevilBro |
| [jump-to-top.js](jump-to-top.js) | JumpToTop | none | Devs.Kaerion |
| [message-link-embeds.js](message-link-embeds.js) | MessageLinkEmbeds | none | TheSun, Ven, RyanCaoDev |
| [message-logger-enhanced.js](message-logger-enhanced.js) | MessageLoggerEnhanced | none | Devs.Aria, EquicordDevs.keircn |
| [mini-chat.js](mini-chat.js) | MiniChat | v0.8.9 | Snues |
| [new-plugins-manager.js](new-plugins-manager.js) | NewPluginsManager | none | Sqaaakoi |
| [no-onboarding-delay.js](no-onboarding-delay.js) | NoOnboardingDelay | none | Devs.nekohaxx |
| [no-system-badge.js](no-system-badge.js) | NoSystemBadge | none | rushii |
| [open-in-app.js](open-in-app.js) | OpenInApp | none | Ven, surgedevs |
| [picture-in-picture.js](picture-in-picture.js) | PictureInPicture | none | Lumap |
| [preview-message.js](preview-message.js) | PreviewMessage | none | Aria |
| [search-fix.js](search-fix.js) | SearchFix | none | EquicordDevs.Jaxx |
| [show-all-message-buttons.js](show-all-message-buttons.js) | ShowAllMessageButtons | none | Nuckyz |
| [show-hidden-channels.js](show-hidden-channels.js) | ShowHiddenChannels | none | Devs.BigDuck, Devs.AverageReactEnjoyer, Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini, EquicordDevs.Oggetto |
| [show-hidden-things.js](show-hidden-things.js) | ShowHiddenThings | none | Devs.Dolfies |
| [spotify-title-display.js](spotify-title-display.js) | SpotifyTitleDisplay | v1.1.2 | Sewsho |
| [staff-tag.js](staff-tag.js) | StaffTag | v1.7.4 | DevilBro |
| [uncompressed-images.js](uncompressed-images.js) | Uncompressed Images | v4.00 | Knew |
| [voice-message-transcriber.js](voice-message-transcriber.js) | VoiceMessageTranscriber | none | TheSun, EquicordDevs.tt |
| [who-reacted.js](who-reacted.js) | WhoReacted | none | Ven, KannaDev, newwares, paige, BioTomateDE |

## Runtime

- Sunbird (Phoenix). JS plugins load from `%LOCALAPPDATA%\DiscordPhoenix\sunbird\plugins`.
- Plugins use the typed `phoenix` API on the QuickJS runtime.
- Some ports are best-effort: anything needing browser-only APIs or native libraries is stubbed or skipped, and each file header documents what was dropped.