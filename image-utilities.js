// @description Adds image and video utilities to Discord's menus: copy, open, save, reverse-search, and gallery browsing for media in messages, avatars, and icons.
// @version 1.0.1
// @author Mr2Fast
// @permissions discord-read http hooks
// @platform desktop
/*
 * ImageUtilities port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: ImageUtilities v5.7.2 by DevilBro.
 *
 * What it does:
 *   Brings the original plugin's media tools into Phoenix's native menus. On any
 *   message carrying an image or video you can copy / open / save that file, run it
 *   through the reverse-search engines, or browse other media in the channel. User
 *   avatars, server icons, and group DM icons get copy / open / save in their menus.
 *
 * How it works:
 *   - A message context action ("Image Actions" / "Video Actions") is registered via
 *     phoenix.ui.addMessageAction. It only shows when the pressed message carries
 *     matching media, read from Phoenix's cached message (attachments, embeds, or a
 *     reaction emoji when that setting is on).
 *   - Copy/open/save run against the media URL. "Copy Image" copies the file URL as
 *     text (Phoenix has no image clipboard); "Save" goes through the Android bridge
 *     (module 40, method 154) and falls back to opening the file in a browser.
 *   - The reverse-search rows append the media URL to each enabled engine and open it;
 *     an "All" row opens every enabled engine at once.
 *   - The gallery row fetches the channel's recent messages, filters them by the
 *     galleryFilter settings, lets you pick one, and opens it.
 *   - Avatar / icon actions fetch the user, guild, or channel from the Discord API and
 *     clean the URL (size/format params stripped, 4096 forced for avatars/icons).
 *   - Menu labels follow the signed-in user's locale (phoenix.discord.me().locale),
 *     with all 28 of the original's language sets carried over.
 *
 * Limitations (original features with no Phoenix counterpart):
 *   - The in-Discord image viewer, zoom / pan / pixel lens, and rescale are DOM/React
 *     tweaks with no counterpart; those settings are not ported.
 *   - NSFW blur (general.nsfwMode) has no counterpart; the toggle is kept but inert.
 *   - Stream-preview actions need ApplicationStreamingStore, which Phoenix does not
 *     expose; places.streamPreviews is kept but inert.
 *   - Guild-header banner actions have no menu counterpart (only the server-list icon).
 *   - The original sniffs file types from magic bytes; this port reads extensions from
 *     the URL instead.
 *   - "Copy Image" puts the file URL on the clipboard as text, not the image bytes.
 *   - "View" opens the file in a browser rather than an in-Discord modal.
 *   - The gallery is a menu row (pick an image, then open it) instead of the original's
 *     viewer arrows.
 *   - Search engines are listed as flat rows instead of a nested "Search with ..." submenu.
 *   - Generic words (Copy Link, Open Link, Copy Media Link, All, Image, Video) stay in
 *     English; the original localizes them through BDFDB's shared strings.
 *   - The original strips Discord's own copy/save menu rows; Phoenix owns those natively.
 */
(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // File type table (mirrors the original). copyable/searchable are true only for
  // jpeg/jpg/png; gif is searchable+gif; video flags mark playable types. The
  // original also carries magic-byte "signs" per type, dropped here because this port
  // has no access to file bytes (extensions come from the URL).
  // ---------------------------------------------------------------------------
  var fileTypes = {
    "3gp":    { copyable: false, searchable: false, gif: false, video: true },
    "avi":    { copyable: false, searchable: false, gif: false, video: true },
    "flv":    { copyable: false, searchable: false, gif: false, video: true },
    "jpeg":   { copyable: true,  searchable: true,  gif: false, video: false },
    "jpg":    { copyable: true,  searchable: true,  gif: false, video: false },
    "gif":    { copyable: false, searchable: true,  gif: true,  video: false },
    "mov":    { copyable: false, searchable: false, gif: false, video: true },
    "mp4":    { copyable: false, searchable: false, gif: false, video: true },
    "mpeg-1": { copyable: false, searchable: false, gif: false, video: true },
    "mpeg-2": { copyable: false, searchable: false, gif: false, video: true },
    "ogg":    { copyable: false, searchable: false, gif: false, video: true },
    "png":    { copyable: true,  searchable: true,  gif: false, video: false },
    "svg":    { copyable: false, searchable: false, gif: false, video: false },
    "webm":   { copyable: false, searchable: false, gif: false, video: true },
    "webp":   { copyable: false, searchable: true,  gif: false, video: false },
    "wmv":    { copyable: false, searchable: false, gif: false, video: true }
  };
  var fileTypeKeys = Object.keys(fileTypes);

  // ---------------------------------------------------------------------------
  // Reverse-search engines (names and URLs copied from the original defaults).
  // raw engines take the URL verbatim; the rest get it URL-encoded.
  // ---------------------------------------------------------------------------
  var engines = {
    Baidu:      { name: "Baidu",       url: "http://image.baidu.com/pcdutu?queryImageUrl=" },
    Bing:       { name: "Bing",        url: "https://www.bing.com/images/search?view=detailv2&iss=sbi&FORM=IRSBIQ&q=imgurl:" },
    Google:     { name: "Google",      url: "https://www.google.com/searchbyimage?sbisrc=cr_1&image_url=" },
    GoogleLens: { name: "Google Lens", url: "https://lens.google.com/uploadbyurl?url=" },
    ImgOps:     { name: "ImgOps",      url: "https://imgops.com/specialized+reverse/", raw: true },
    IQDB:       { name: "IQDB",        url: "https://iqdb.org/?url=" },
    Reddit:     { name: "Reddit",      url: "http://karmadecay.com/search?q=" },
    SauceNAO:   { name: "SauceNAO",    url: "https://saucenao.com/search.php?db=999&url=" },
    Sogou:      { name: "Sogou",       url: "http://pic.sogou.com/ris?flag=1&drag=0&flag=1&query=" },
    TinEye:     { name: "TinEye",      url: "https://tineye.com/search?url=" },
    WhatAnime:  { name: "WhatAnime",   url: "https://trace.moe/?url=" },
    Yandex:     { name: "Yandex",      url: "https://yandex.com/images/search?rpt=imageview&url=" }
  };
  var engineKeys = Object.keys(engines);

  // ---------------------------------------------------------------------------
  // Settings. Flat keys mirror the original's nested groups. Names, defaults and
  // meanings are kept from the original; DOM-only groups (zoom/rescale/details) are
  // documented in the header instead of being faked here. nsfwMode and streamPreviews
  // are kept for parity but have no effect in this port.
  // ---------------------------------------------------------------------------
  var specs = {
    general_nsfwMode: {
      type: "switch",
      title: "NSFW mode",
      description: "Blurs media posted in NSFW channels. Kept for parity — no counterpart in this port, so it does nothing here.",
      default: false
    },
    viewer_galleryMode: {
      type: "switch",
      title: "Gallery mode",
      description: "Enables Gallery Mode to quick-switch between images (adds a gallery row to pick and open channel media).",
      default: true
    },
    places_userAvatars: { type: "switch", title: "User Avatars", description: "Adds image actions to user avatars.", default: true },
    places_groupIcons:  { type: "switch", title: "Group Icons",  description: "Adds image actions to group DM icons.",    default: true },
    places_guildIcons:  { type: "switch", title: "Server Icons", description: "Adds image actions to server icons.",      default: true },
    places_streamPreviews: {
      type: "switch",
      title: "Stream Previews",
      description: "Adds image actions to stream previews. Kept for parity — Phoenix exposes no stream store, so it does nothing here.",
      default: true
    },
    places_emojis: { type: "switch", title: "Custom Emojis/Emotes", description: "Treats reaction emojis as media in message actions.", default: true }
  };
  for (var ei = 0; ei < engineKeys.length; ei++) {
    specs["engine_" + engineKeys[ei]] = {
      type: "switch",
      title: engines[engineKeys[ei]].name,
      description: "Enable the " + engines[engineKeys[ei]].name + " reverse-search engine.",
      default: true
    };
  }
  for (var fi = 0; fi < fileTypeKeys.length; fi++) {
    specs["galleryFilter_" + fileTypeKeys[fi]] = {
      type: "switch",
      title: "Gallery: " + fileTypeKeys[fi],
      description: "Include " + fileTypeKeys[fi] + " media in the gallery.",
      default: true
    };
  }
  var settings = phoenix.settings.define(specs);

  // ---------------------------------------------------------------------------
  // Labels. Every language set from the original is carried over verbatim.
  // ---------------------------------------------------------------------------
  var labelSets = {
    bg: {
      context_copy: "Копирайте {{var0}}",
      context_imageactions: "Действия с изображения",
      context_lenssize: "Размер на обектива",
      context_saveas: "Запазете {{var0}} като ...",
      context_searchwith: "Търсете {{var0}} с ...",
      context_streamactions: "Действия за визуализация на потока",
      context_videoactions: "Видео действия",
      context_view: "Преглед {{var0}}",
      context_zoomspeed: "Скорост на мащабиране",
      submenu_disabled: "Всички инвалиди",
      toast_copy_failed: "{{var0}} не можа да бъде копиран в клипборда",
      toast_copy_success: "{{var0}} беше копиран в клипборда",
      toast_save_failed: "{{var0}} не можа да бъде запазен в '{{var1}}'",
      toast_save_success: "{{var0}} бе запазено в '{{var1}}'"
    },
    cs: {
      context_copy: "Zkopírovat {{var0}}",
      context_imageactions: "Akce s obrázky",
      context_lenssize: "Velikost lupy",
      context_saveas: "Uložit {{var0}} jako...",
      context_searchwith: "Hledat {{var0}} pomocí...",
      context_streamactions: "Akce náhledu streamu",
      context_videoactions: "Video akce",
      context_view: "Zobrazit {{var0}}",
      context_zoomspeed: "Rychlost zoomu",
      submenu_disabled: "Vše zakázáno",
      toast_copy_failed: "{{var0}} nemohl být zkopírován do schránky",
      toast_copy_success: "{{var0}} byl zkopírován do schránky",
      toast_save_failed: "{{var0}} nemohl být uložen do '{{var1}}'",
      toast_save_success: "{{var0}} bylo uložen do '{{var1}}'"
    },
    da: {
      context_copy: "Kopiér {{var0}}",
      context_imageactions: "Billedhandlinger",
      context_lenssize: "Objektivstørrelse",
      context_saveas: "Gem {{var0}} som ...",
      context_searchwith: "Søg i {{var0}} med ...",
      context_streamactions: "Stream forhåndsvisningshandlinger",
      context_videoactions: "Videohandlinger",
      context_view: "Se {{var0}}",
      context_zoomspeed: "Zoomhastighed",
      submenu_disabled: "Alle handicappede",
      toast_copy_failed: "{{var0}} kunne ikke kopieres til udklipsholderen",
      toast_copy_success: "{{var0}} blev kopieret til udklipsholderen",
      toast_save_failed: "{{var0}} kunne ikke gemmes i '{{var1}}'",
      toast_save_success: "{{var0}} blev gemt i '{{var1}}'"
    },
    de: {
      context_copy: "{{var0}} kopieren",
      context_imageactions: "Bildaktionen",
      context_lenssize: "Linsengröße",
      context_saveas: "{{var0}} speichern als ...",
      context_searchwith: "{{var0}} suchen mit ...",
      context_streamactions: "Stream-Vorschau-Aktionen",
      context_videoactions: "Videoaktionen",
      context_view: "{{var0}} ansehen",
      context_zoomspeed: "Zoomgeschwindigkeit",
      submenu_disabled: "Alle deaktiviert",
      toast_copy_failed: "{{var0}} konnte nicht in die Zwischenablage kopiert werden",
      toast_copy_success: "{{var0}} wurde in die Zwischenablage kopiert",
      toast_save_failed: "{{var0}} konnte nicht in '{{var1}}' gespeichert werden",
      toast_save_success: "{{var0}} wurde in '{{var1}}' gespeichert"
    },
    el: {
      context_copy: "Αντιγραφή {{var0}}",
      context_imageactions: "Ενέργειες εικόνας",
      context_lenssize: "Μέγεθος φακού",
      context_saveas: "Αποθήκευση {{var0}} ως ...",
      context_searchwith: "Αναζήτηση {{var0}} με ...",
      context_streamactions: "Ενέργειες προεπισκόπησης ροής",
      context_videoactions: "Ενέργειες βίντεο",
      context_view: "Προβολή {{var0}}",
      context_zoomspeed: "Ταχύτητα ζουμ",
      submenu_disabled: "Όλα τα άτομα με ειδικές ανάγκες",
      toast_copy_failed: "Δεν ήταν δυνατή η αντιγραφή του {{var0}} στο πρόχειρο",
      toast_copy_success: "Το {{var0}} αντιγράφηκε στο πρόχειρο",
      toast_save_failed: "Δεν ήταν δυνατή η αποθήκευση του {{var0}} στο '{{var1}}'",
      toast_save_success: "Το {{var0}} αποθηκεύτηκε στο '{{var1}}'"
    },
    es: {
      context_copy: "Copiar {{var0}}",
      context_imageactions: "Acciones de imagen",
      context_lenssize: "Tamaño de la lente",
      context_saveas: "Guardar {{var0}} como ...",
      context_searchwith: "Buscar {{var0}} con ...",
      context_streamactions: "Acciones de vista previa de transmisión",
      context_videoactions: "Acciones de vídeo",
      context_view: "Ver {{var0}}",
      context_zoomspeed: "Velocidad de zoom",
      submenu_disabled: "Todos discapacitados",
      toast_copy_failed: "{{var0}} no se pudo copiar al portapapeles",
      toast_copy_success: "{{var0}} se copió en el portapapeles",
      toast_save_failed: "{{var0}} no se pudo guardar en '{{var1}}'",
      toast_save_success: "{{var0}} se guardó en '{{var1}}'"
    },
    fi: {
      context_copy: "Kopioi {{var0}}",
      context_imageactions: "Kuvatoiminnot",
      context_lenssize: "Linssin koko",
      context_saveas: "Tallenna {{var0}} nimellä ...",
      context_searchwith: "Tee haku {{var0}} ...",
      context_streamactions: "Streamin esikatselutoiminnot",
      context_videoactions: "Videotoiminnot",
      context_view: "Näytä {{var0}}",
      context_zoomspeed: "Zoomausnopeus",
      submenu_disabled: "Kaikki vammaiset",
      toast_copy_failed: "Kohdetta {{var0}} ei voitu kopioida leikepöydälle",
      toast_copy_success: "{{var0}} kopioitiin leikepöydälle",
      toast_save_failed: "Kohdetta {{var0}} ei voitu tallentaa kansioon '{{var1}}'",
      toast_save_success: "{{var0}} tallennettiin kansioon '{{var1}}'"
    },
    fr: {
      context_copy: "Copier {{var0}}",
      context_imageactions: "Actions sur les images",
      context_lenssize: "Taille de l'objectif",
      context_saveas: "Enregistrer {{var0}} sous ...",
      context_searchwith: "Rechercher {{var0}} avec ...",
      context_streamactions: "Actions d'aperçu de flux",
      context_videoactions: "Actions vidéo",
      context_view: "Afficher {{var0}}",
      context_zoomspeed: "Vitesse de zoom",
      submenu_disabled: "Tout désactivé",
      toast_copy_failed: "{{var0}} n'a pas pu être copié dans le presse-papiers",
      toast_copy_success: "{{var0}} a été copié dans le presse-papiers",
      toast_save_failed: "{{var0}} n'a pas pu être enregistré dans '{{var1}}'",
      toast_save_success: "{{var0}} a été enregistré dans '{{var1}}'"
    },
    hi: {
      context_copy: "कॉपी {{var0}}",
      context_imageactions: "छवि क्रियाएँ",
      context_lenssize: "लेंस का आकार",
      context_saveas: "{{var0}} को इस रूप में सेव करें...",
      context_searchwith: "इसके साथ {{var0}} खोजें ...",
      context_streamactions: "स्ट्रीम पूर्वावलोकन क्रियाएं",
      context_videoactions: "वीडियो क्रिया",
      context_view: "देखें {{var0}}",
      context_zoomspeed: "ज़ूम गति",
      submenu_disabled: "सभी अक्षम",
      toast_copy_failed: "{{var0}} को क्लिपबोर्ड पर कॉपी नहीं किया जा सका",
      toast_copy_success: "{{var0}} को क्लिपबोर्ड पर कॉपी किया गया था",
      toast_save_failed: "{{var0}} '{{var1}}' में सहेजा नहीं जा सका",
      toast_save_success: "{{var0}} '{{var1}}' में सहेजा गया था"
    },
    hr: {
      context_copy: "Kopiraj {{var0}}",
      context_imageactions: "Radnje slike",
      context_lenssize: "Veličina leće",
      context_saveas: "Spremi {{var0}} kao ...",
      context_searchwith: "Traži {{var0}} sa ...",
      context_streamactions: "Radnje pregleda streama",
      context_videoactions: "Video radnje",
      context_view: "Pogledajte {{var0}}",
      context_zoomspeed: "Brzina zumiranja",
      submenu_disabled: "Svi invalidi",
      toast_copy_failed: "{{var0}} nije moguće kopirati u međuspremnik",
      toast_copy_success: "{{var0}} je kopirano u međuspremnik",
      toast_save_failed: "{{var0}} nije moguće spremiti u '{{var1}}'",
      toast_save_success: "{{var0}} spremljeno je u '{{var1}}'"
    },
    hu: {
      context_copy: "{{var0}} másolása",
      context_imageactions: "Képműveletek",
      context_lenssize: "Lencse mérete",
      context_saveas: "{{var0}} mentése másként ...",
      context_searchwith: "Keresés a következőben: {{var0}} a következővel:",
      context_streamactions: "Stream előnézeti műveletek",
      context_videoactions: "Videóműveletek",
      context_view: "Megtekintés: {{var0}}",
      context_zoomspeed: "Zoom sebesség",
      submenu_disabled: "Minden fogyatékkal él",
      toast_copy_failed: "A {{var0}} fájl nem másolható a vágólapra",
      toast_copy_success: "A {{var0}} elemet a vágólapra másolta",
      toast_save_failed: "A {{var0}} fájl mentése nem sikerült a '{{var1}}' mappába",
      toast_save_success: "{{var0}} mentve a '{{var1}}' mappába"
    },
    it: {
      context_copy: "Copia {{var0}}",
      context_imageactions: "Azioni immagine",
      context_lenssize: "Dimensione della lente",
      context_saveas: "Salva {{var0}} come ...",
      context_searchwith: "Cerca {{var0}} con ...",
      context_streamactions: "Azioni di anteprima del flusso",
      context_videoactions: "Azioni video",
      context_view: "Visualizza {{var0}}",
      context_zoomspeed: "Velocità dello zoom",
      submenu_disabled: "Tutti disabilitati",
      toast_copy_failed: "{{var0}} non può essere copiato negli appunti",
      toast_copy_success: "{{var0}} è stato copiato negli appunti",
      toast_save_failed: "Impossibile salvare {{var0}} in '{{var1}}'",
      toast_save_success: "{{var0}} è stato salvato in '{{var1}}'"
    },
    ja: {
      context_copy: "{{var0}} をコピーします",
      context_imageactions: "画像アクション",
      context_lenssize: "レンズサイズ",
      context_saveas: "{{var0}} を...として保存します",
      context_searchwith: "{{var0}} を...で検索",
      context_streamactions: "ストリーム プレビュー アクション",
      context_videoactions: "ビデオ アクション",
      context_view: "{{var0}} を表示",
      context_zoomspeed: "ズーム速度",
      submenu_disabled: "すべて無効",
      toast_copy_failed: "{{var0}} をクリップボードにコピーできませんでした",
      toast_copy_success: "{{var0}} がクリップボードにコピーされました",
      toast_save_failed: "{{var0}} を「'{{var1}}'」に保存できませんでした",
      toast_save_success: "{{var0}} は「'{{var1}}'」に保存されました"
    },
    ko: {
      context_copy: "{{var0}} 복사",
      context_imageactions: "이미지 작업",
      context_lenssize: "렌즈 크기",
      context_saveas: "{{var0}} 을 다른 이름으로 저장 ...",
      context_searchwith: "{{var0}} 검색 ...",
      context_streamactions: "스트림 미리보기 작업",
      context_videoactions: "비디오 작업",
      context_view: "{{var0}} 보기",
      context_zoomspeed: "줌 속도",
      submenu_disabled: "모두 비활성화 됨",
      toast_copy_failed: "{{var0}} 을 클립 보드에 복사 할 수 없습니다.",
      toast_copy_success: "{{var0}} 이 클립 보드에 복사되었습니다.",
      toast_save_failed: "{{var0}} 을 '{{var1}}'에 저장할 수 없습니다.",
      toast_save_success: "{{var0}} 이 '{{var1}}'에 저장되었습니다."
    },
    lt: {
      context_copy: "Kopijuoti {{var0}}",
      context_imageactions: "Vaizdo veiksmai",
      context_lenssize: "Objektyvo dydis",
      context_saveas: "Išsaugoti '{{var0}}' kaip ...",
      context_searchwith: "Ieškoti {{var0}} naudojant ...",
      context_streamactions: "Srauto peržiūros veiksmai",
      context_videoactions: "Vaizdo įrašų veiksmai",
      context_view: "Žiūrėti {{var0}}",
      context_zoomspeed: "Priartinimo greitis",
      submenu_disabled: "Visi neįgalūs",
      toast_copy_failed: "{{var0}} nepavyko nukopijuoti į mainų sritį",
      toast_copy_success: "{{var0}} buvo nukopijuota į mainų sritį",
      toast_save_failed: "Nepavyko išsaugoti {{var0}} aplanke '{{var1}}'",
      toast_save_success: "{{var0}} išsaugotas aplanke '{{var1}}'"
    },
    nl: {
      context_copy: "Kopieer {{var0}}",
      context_imageactions: "Afbeeldingsacties",
      context_lenssize: "Lens Maat",
      context_saveas: "Bewaar {{var0}} als ...",
      context_searchwith: "Zoek {{var0}} met ...",
      context_streamactions: "Stream Preview-acties",
      context_videoactions: "Video-acties",
      context_view: "Bekijk {{var0}}",
      context_zoomspeed: "Zoom snelheid",
      submenu_disabled: "Allemaal uitgeschakeld",
      toast_copy_failed: "{{var0}} kan niet naar het klembord worden gekopieerd",
      toast_copy_success: "{{var0}} is naar het klembord gekopieerd",
      toast_save_failed: "{{var0}} kan niet worden opgeslagen in '{{var1}}'",
      toast_save_success: "{{var0}} is opgeslagen in '{{var1}}'"
    },
    no: {
      context_copy: "Kopier {{var0}}",
      context_imageactions: "Bildehandlinger",
      context_lenssize: "Linsestørrelse",
      context_saveas: "Lagre {{var0}} som ...",
      context_searchwith: "Søk på {{var0}} med ...",
      context_streamactions: "Strøm forhåndsvisningshandlinger",
      context_videoactions: "Videohandlinger",
      context_view: "Vis {{var0}}",
      context_zoomspeed: "Zoomhastighet",
      submenu_disabled: "Alle funksjonshemmede",
      toast_copy_failed: "{{var0}} kunne ikke kopieres til utklippstavlen",
      toast_copy_success: "{{var0}} ble kopiert til utklippstavlen",
      toast_save_failed: "{{var0}} kunne ikke lagres i '{{var1}}'",
      toast_save_success: "{{var0}} ble lagret i '{{var1}}'"
    },
    pl: {
      context_copy: "Kopiuj {{var0}}",
      context_imageactions: "Działania związane z obrazem",
      context_lenssize: "Rozmiar soczewki",
      context_saveas: "Zapisz {{var0}} jako ...",
      context_searchwith: "Wyszukaj {{var0}} za pomocą ...",
      context_streamactions: "Akcje podglądu strumienia",
      context_videoactions: "Akcje wideo",
      context_view: "Wyświetl {{var0}}",
      context_zoomspeed: "Szybkość zoomu",
      submenu_disabled: "Wszystkie wyłączone",
      toast_copy_failed: "Nie można skopiować {{var0}} do schowka",
      toast_copy_success: "{{var0}} został skopiowany do schowka",
      toast_save_failed: "Nie można zapisać {{var0}} w '{{var1}}'",
      toast_save_success: "{{var0}} został zapisany w '{{var1}}'"
    },
    "pt-BR": {
      context_copy: "Copiar {{var0}}",
      context_imageactions: "Ações de imagem",
      context_lenssize: "Tamanho da lente",
      context_saveas: "Salvar {{var0}} como ...",
      context_searchwith: "Pesquisar {{var0}} com ...",
      context_streamactions: "Ações de visualização de fluxo",
      context_videoactions: "Ações de vídeo",
      context_view: "Visualizar {{var0}}",
      context_zoomspeed: "Velocidade do zoom",
      submenu_disabled: "Todos desativados",
      toast_copy_failed: "{{var0}} não pôde ser copiado para a área de transferência",
      toast_copy_success: "{{var0}} foi copiado para a área de transferência",
      toast_save_failed: "{{var0}} não pôde ser salvo em '{{var1}}'",
      toast_save_success: "{{var0}} foi salvo em '{{var1}}'"
    },
    ro: {
      context_copy: "Copiați {{var0}}",
      context_imageactions: "Acțiuni de imagine",
      context_lenssize: "Dimensiunea obiectivului",
      context_saveas: "Salvați {{var0}} ca ...",
      context_searchwith: "Căutați {{var0}} cu ...",
      context_streamactions: "Acțiuni de previzualizare în flux",
      context_videoactions: "Acțiuni video",
      context_view: "Vizualizați {{var0}}",
      context_zoomspeed: "Viteza de zoom",
      submenu_disabled: "Toate sunt dezactivate",
      toast_copy_failed: "{{var0}} nu a putut fi copiat în clipboard",
      toast_copy_success: "{{var0}} a fost copiat în clipboard",
      toast_save_failed: "{{var0}} nu a putut fi salvat în '{{var1}}'",
      toast_save_success: "{{var0}} a fost salvat în '{{var1}}'"
    },
    ru: {
      context_copy: "Скопируйте {{var0}}",
      context_imageactions: "Действия с изображением",
      context_lenssize: "Размер линзы",
      context_saveas: "Сохранить {{var0}} как ...",
      context_searchwith: "Искать {{var0}} с помощью ...",
      context_streamactions: "Действия предварительного просмотра трансляции",
      context_videoactions: "Действия с видео",
      context_view: "Посмотреть {{var0}}",
      context_zoomspeed: "Скорость масштабирования",
      submenu_disabled: "Все отключены",
      toast_copy_failed: "{{var0}} не удалось скопировать в буфер обмена",
      toast_copy_success: "{{var0}} скопирован в буфер обмена",
      toast_save_failed: "{{var0}} не удалось сохранить в '{{var1}}'",
      toast_save_success: "{{var0}} был сохранен в '{{var1}}'"
    },
    sv: {
      context_copy: "Kopiera {{var0}}",
      context_imageactions: "Bildåtgärder",
      context_lenssize: "Linsstorlek",
      context_saveas: "Spara {{var0}} som ...",
      context_searchwith: "Sök {{var0}} med ...",
      context_streamactions: "Streama förhandsgranskningsåtgärder",
      context_videoactions: "Videoåtgärder",
      context_view: "Visa {{var0}}",
      context_zoomspeed: "Zoomhastighet",
      submenu_disabled: "Alla funktionshindrade",
      toast_copy_failed: "{{var0}} kunde inte kopieras till Urklipp",
      toast_copy_success: "{{var0}} kopierades till Urklipp",
      toast_save_failed: "{{var0}} kunde inte sparas i '{{var1}}'",
      toast_save_success: "{{var0}} sparades i '{{var1}}'"
    },
    th: {
      context_copy: "คัดลอก{{var0}}",
      context_imageactions: "การทำงานของรูปภาพ",
      context_lenssize: "ขนาดเลนส์",
      context_saveas: "บันทึก{{var0}}เป็น ...",
      context_searchwith: "ค้นหา{{var0}} ้วย ...",
      context_streamactions: "การดำเนินการแสดงตัวอย่างสตรีม",
      context_videoactions: "การกระทำของวิดีโอ",
      context_view: "ดู{{var0}}",
      context_zoomspeed: "ความเร็วในการซูม",
      submenu_disabled: "ปิดใช้งานทั้งหมด",
      toast_copy_failed: "ไม่สามารถคัดลอก{{var0}}ไปยังคลิปบอร์ดได้",
      toast_copy_success: "คัดลอก{{var0}}ไปยังคลิปบอร์ดแล้ว",
      toast_save_failed: "ไม่สามารถบันทึก{{var0}}ใน '{{var1}}'",
      toast_save_success: "{{var0}} ูกบันทึกใน '{{var1}}'"
    },
    tr: {
      context_copy: "{{var0}} kopyala",
      context_imageactions: "Görüntü Eylemleri",
      context_lenssize: "Lens Boyutu",
      context_saveas: "{{var0}} farklı kaydet ...",
      context_searchwith: "{{var0}} şununla ara ...",
      context_streamactions: "Akış Önizleme İşlemleri",
      context_videoactions: "Video Eylemleri",
      context_view: "{{var0}} görüntüle",
      context_zoomspeed: "yakınlaştırma hızı",
      submenu_disabled: "Hepsi devre dışı",
      toast_copy_failed: "{{var0}} panoya kopyalanamadı",
      toast_copy_success: "{{var0}} panoya kopyalandı",
      toast_save_failed: "{{var0}}, '{{var1}}' konumuna kaydedilemedi",
      toast_save_success: "{{var0}}, '{{var1}}' konumuna kaydedildi"
    },
    uk: {
      context_copy: "Копіювати {{var0}}",
      context_imageactions: "Дії із зображеннями",
      context_lenssize: "Розмір лінзи",
      context_saveas: "Збережіть {{var0}} як ...",
      context_searchwith: "Шукати {{var0}} за допомогою ...",
      context_streamactions: "Дії попереднього перегляду потоку",
      context_videoactions: "Відео дії",
      context_view: "Переглянути {{var0}}",
      context_zoomspeed: "Швидкість масштабування",
      submenu_disabled: "Всі інваліди",
      toast_copy_failed: "Не вдалося скопіювати {{var0}} у буфер обміну",
      toast_copy_success: "{{var0}} скопійовано в буфер обміну",
      toast_save_failed: "Не вдалося зберегти {{var0}} у '{{var1}}'",
      toast_save_success: "{{var0}} було збережено у '{{var1}}'"
    },
    vi: {
      context_copy: "Sao chép {{var0}}",
      context_imageactions: "Hành động hình ảnh",
      context_lenssize: "Kích thước ống kính",
      context_saveas: "Lưu {{var0}} dưới dạng ...",
      context_searchwith: "Tìm kiếm {{var0}} bằng ...",
      context_streamactions: "Tác vụ xem trước luồng",
      context_videoactions: "Hành động video",
      context_view: "Xem {{var0}}",
      context_zoomspeed: "tốc độ thu phóng",
      submenu_disabled: "Tất cả đã bị vô hiệu hóa",
      toast_copy_failed: "Không thể sao chép {{var0}} vào khay nhớ tạm",
      toast_copy_success: "{{var0}} đã được sao chép vào khay nhớ tạm",
      toast_save_failed: "Không thể lưu {{var0}} trong '{{var1}}'",
      toast_save_success: "{{var0}} đã được lưu trong '{{var1}}'"
    },
    "zh-CN": {
      context_copy: "复制 {{var0}}",
      context_imageactions: "图像动作",
      context_lenssize: "缩放尺寸",
      context_saveas: "将 {{var0}} 另存到...",
      context_searchwith: "搜索 {{var0}} 使用...",
      context_streamactions: "流预览操作",
      context_videoactions: "视频动作",
      context_view: "查看 {{var0}}",
      context_zoomspeed: "变焦速度",
      submenu_disabled: "全部禁用",
      toast_copy_failed: "{{var0}} 无法复制到剪贴板",
      toast_copy_success: "{{var0}} 已复制到剪贴板",
      toast_save_failed: "{{var0}} 无法保存到'{{var1}}'",
      toast_save_success: "{{var0}} 已保存到'{{var1}}'"
    },
    "zh-TW": {
      context_copy: "複製 {{var0}}",
      context_imageactions: "圖像動作",
      context_lenssize: "縮放尺寸",
      context_saveas: "將 {{var0}} 另存到...",
      context_searchwith: "搜尋 {{var0}} 使用...",
      context_streamactions: "流預覽操作",
      context_videoactions: "視頻動作",
      context_view: "預覽 {{var0}}",
      context_zoomspeed: "变焦速度",
      submenu_disabled: "全部關閉",
      toast_copy_failed: "{{var0}} 無法複製到剪貼簿",
      toast_copy_success: "{{var0}} 已複製到剪貼簿",
      toast_save_failed: "{{var0}} 無法儲存到 '{{var1}}'",
      toast_save_success: "{{var0}} 已儲存到 '{{var1}}'"
    },
    en: {
      context_copy: "Copy {{var0}}",
      context_imageactions: "Image Actions",
      context_lenssize: "Lens size",
      context_saveas: "Save {{var0}} as ...",
      context_searchwith: "Search {{var0}} with ...",
      context_streamactions: "Stream Preview Actions",
      context_videoactions: "Video Actions",
      context_view: "View {{var0}}",
      context_zoomspeed: "Zoom speed",
      submenu_disabled: "All disabled",
      toast_copy_failed: "{{var0}} could not be copied to the Clipboard",
      toast_copy_success: "{{var0}} was copied to the Clipboard",
      toast_save_failed: "{{var0}} could not be saved in '{{var1}}'",
      toast_save_success: "{{var0}} was saved in '{{var1}}'"
    }
  };
  var labels = labelsen();
  function labelsen() { return labelSets.en; }

  // ---------------------------------------------------------------------------
  // URL helpers (ported from the original's removeSizeInUrl / removeFormatInUrl).
  // ---------------------------------------------------------------------------
  function removeSizeInUrl(url) {
    return (url || "").split(/[&?]width=/)[0].split(/[&?]height=/)[0].split(/[&?]size=/)[0]
      .split(/[&?]width=/)[0].split(/[&?]height=/)[0].split(/[&?]size=/)[0];
  }
  function removeFormatInUrl(url) {
    return (url || "").replace(/format\=[A-z]+(\&){0,1}/g, "");
  }
  function cleanUrl(url) {
    var u = removeFormatInUrl(removeSizeInUrl(url));
    if (u.indexOf("discordapp.com/avatars/") > 0 || u.indexOf("discordapp.com/icons/") > 0) u = u + "?size=4096";
    return u;
  }
  function pathnameOf(url) {
    var u = url || "";
    var scheme = u.indexOf("://");
    if (scheme >= 0) {
      var rest = u.slice(scheme + 3);
      var slash = rest.indexOf("/");
      return slash >= 0 ? rest.slice(slash) : "/";
    }
    var slash = u.indexOf("/");
    return slash >= 0 ? u.slice(slash) : "/";
  }
  function getExtension(url) {
    var u = (url || "").split("?")[0].split("#")[0];
    var slash = u.lastIndexOf("/");
    var file = slash >= 0 ? u.slice(slash + 1) : u;
    var dot = file.lastIndexOf(".");
    if (dot < 0) return "";
    return file.slice(dot + 1).toLowerCase();
  }
  function sanitizeName(name) {
    var s = (name || "").replace(/:/g, "");
    if (typeof escape === "function") { try { return escape(s); } catch (e) { return s; } }
    return s;
  }

  // isValid mirrors the original: data: URLs sniff their MIME subtype, other URLs are
  // matched by extension against the fileTypes table (streams and images-ext-external
  // URLs always count).
  function isValid(url, type) {
    if (!url) return false;
    if (url.indexOf("data:") === 0 && url.indexOf("base64") > -1) {
      var fileType = (url.split("/")[1] || "").split(";")[0];
      if (!type) return !!fileTypes[fileType];
      return type !== "searchable" && !!(fileTypes[fileType] && fileTypes[fileType][type]);
    }
    var file = (pathnameOf(url) || "").split("%3A")[0].toLowerCase();
    if (!file) return false;
    var isStream = url.indexOf("discord.com/streams/guild:") > -1 ||
      url.indexOf("discordapp.com/streams/guild:") > -1 ||
      url.indexOf("discordapp.net/streams/guild:") > -1;
    var isImagesExt = url.indexOf("https://images-ext-1.discordapp.net/") === 0 ||
      url.indexOf("https://images-ext-2.discordapp.net/") === 0;
    var anySuffix = fileTypeKeys.some(function (t) { return file.endsWith("/" + t) || file.endsWith("." + t); });
    if (!type) return isStream || isImagesExt || anySuffix;
    if ((type === "copyable" || type === "searchable") && isStream) return true;
    return fileTypeKeys.filter(function (t) { return fileTypes[t][type]; }).some(function (t) {
      return file.endsWith("/" + t) || file.endsWith("." + t);
    });
  }

  // ---------------------------------------------------------------------------
  // Media extraction from a cached message (attachments, embeds, reaction emojis).
  // ---------------------------------------------------------------------------
  function makeMedia(fileUrl, originalUrl, alternativeName, contentType) {
    var src = (fileUrl || "").replace(/^url\(|\)$|"|'/g, "");
    var original = (originalUrl || fileUrl || "").replace(/^url\(|\)$|"|'/g, "");
    var file = src;
    if (file.indexOf("https://images-ext-1.discordapp.net/external/") > -1 ||
      file.indexOf("https://images-ext-2.discordapp.net/external/") > -1) {
      if (file.split("/https/").length > 1) file = "https://" + file.split("/https/").pop();
      else if (file.split("/http/").length > 1) file = "http://" + file.split("/http/").pop();
    }
    var ext = getExtension(file);
    var ct = (contentType || "").split("/")[0].toLowerCase();
    var isVideo = ct === "video" || !!(ext && fileTypes[ext] && fileTypes[ext].video);
    return {
      file: file,
      src: src,
      original: original,
      isGuildSpecific: /^https:\/\/cdn\.discordapp\.com\/guilds\/\d+\/users\/\d+/.test(src),
      fileType: ext,
      isVideo: isVideo,
      alternativeName: sanitizeName(alternativeName)
    };
  }

  function scanMedia(message) {
    var out = { hasImage: false, hasVideo: false, primary: null };
    var attachments = message.attachments || [];
    for (var i = 0; i < attachments.length; i++) {
      var a = attachments[i];
      if (!a || !a.url) continue;
      if (a.filename && a.filename.indexOf("SPOILER_") === 0) continue;
      var contentType = (a.content_type || "").split("/")[0].toLowerCase();
      var ext = getExtension(a.url);
      var isVideo = contentType === "video" || !!(ext && fileTypes[ext] && fileTypes[ext].video);
      if (isVideo) out.hasVideo = true; else out.hasImage = true;
      if (!out.primary) out.primary = makeMedia(a.proxy_url || a.url, a.url, a.filename || a.title || "", a.content_type || "");
    }
    var embeds = message.embeds || [];
    for (var j = 0; j < embeds.length; j++) {
      var e = embeds[j];
      if (!e) continue;
      var media = e.image || e.thumbnail || e.video;
      if (!media || !media.url) continue;
      var isVideoEmbed = e.type === "video" || !!e.video;
      if (isVideoEmbed) out.hasVideo = true; else out.hasImage = true;
      if (!out.primary) out.primary = makeMedia(media.proxy_url || media.url, media.url, "", e.type || "");
    }
    if (!out.primary && settings.places_emojis) {
      var reactions = message.reactions || [];
      for (var k = 0; k < reactions.length; k++) {
        var emoji = reactions[k] && reactions[k].emoji;
        if (emoji && emoji.id) {
          var url = "https://cdn.discordapp.com/emojis/" + emoji.id + (emoji.animated ? ".gif" : ".png");
          out.primary = makeMedia(url, url, emoji.name || "", "image");
          out.hasImage = true;
          break;
        }
      }
    }
    return out;
  }

  function getMedia(ctx) {
    if (!ctx || !ctx.message) return null;
    return scanMedia(ctx.message).primary;
  }

  // ---------------------------------------------------------------------------
  // Small IO helpers.
  // ---------------------------------------------------------------------------
  function discordGet(path) {
    return phoenix.discord.get(path).then(function (res) { return res.json(); }).catch(function () { return null; });
  }
  function openUrl(url) {
    if (!url) return;
    try { if (phoenix.ui && phoenix.ui.openUrl) phoenix.ui.openUrl(url); } catch (e) { /* ignore */ }
  }
  function copyText(text) {
    try { if (phoenix.ui && phoenix.ui.copy) phoenix.ui.copy(text); } catch (e) { /* ignore */ }
  }
  function toastOk(text) {
    try { if (phoenix.ui && phoenix.ui.toast) phoenix.ui.toast(text); } catch (e) { /* ignore */ }
  }
  function toastBad(text) {
    try {
      if (phoenix.ui && phoenix.ui.notify) phoenix.ui.notify({ title: "Image Utilities", body: text, accent: 0xFFFF0000 });
      else if (phoenix.ui && phoenix.ui.toast) phoenix.ui.toast(text);
    } catch (e) { /* ignore */ }
  }
  function saveFile(url, typeWord) {
    if (!url) return;
    var saved = false;
    try {
      if (phoenix.bridge && phoenix.bridge.invoke) saved = phoenix.bridge.invoke(40, 154, { url: url }) === true;
    } catch (e) { saved = false; }
    if (saved) {
      var p = phoenix.platform;
      var where = (p === "android" || p === "ios") ? "device" : "PC";
      toastOk(labels.toast_save_success.replace("{{var0}}", typeWord).replace("{{var1}}", where));
      return;
    }
    openUrl(url);
  }

  // ---------------------------------------------------------------------------
  // Message action handlers.
  // ---------------------------------------------------------------------------
  function copyLink(ctx) {
    var m = getMedia(ctx);
    if (!m || !m.original || m.original.indexOf("data:") === 0) return;
    copyText(cleanUrl(m.original));
    toastOk("Link copied");
  }
  function copyMediaLink(ctx) {
    var m = getMedia(ctx);
    if (!m || !m.file || m.file === m.original || m.original.indexOf("data:") === 0) return;
    copyText(cleanUrl(m.file));
    toastOk("Link copied");
  }
  function openLink(ctx) {
    var m = getMedia(ctx);
    if (!m || !m.original || m.original.indexOf("data:") === 0) return;
    openUrl(m.original);
  }
  function copyImage(ctx) {
    var m = getMedia(ctx);
    if (!m || !isValid(m.file, "copyable")) return;
    var url = (m.original || m.file).replace("https://media.discordapp.net", "https://cdn.discordapp.com");
    var typeWord = m.isVideo ? "Video" : "Image";
    copyText(url);
    toastOk(labels.toast_copy_success.replace("{{var0}}", typeWord));
  }
  function viewImage(ctx) {
    var m = getMedia(ctx);
    if (!m) return;
    openUrl(m.src || m.file || m.original);
  }
  function saveImage(ctx) {
    var m = getMedia(ctx);
    if (!m) return;
    saveFile(m.original || m.file, m.isVideo ? "Video" : "Image");
  }
  function searchWith(ctx, key) {
    var m = getMedia(ctx);
    if (!m || !m.original) return;
    var engine = engines[key];
    if (!engine) return;
    openUrl(engine.url + (engine.raw ? m.original : encodeURIComponent(m.original)));
  }
  function searchAll(ctx) {
    var m = getMedia(ctx);
    if (!m || !m.original) return;
    for (var i = 0; i < engineKeys.length; i++) {
      if (settings["engine_" + engineKeys[i]]) searchWith(ctx, engineKeys[i]);
    }
  }

  // Gallery: collect this channel's media, filter by galleryFilter, let the user pick.
  function collectGalleryImages(messages, isVideo) {
    var out = [];
    var seen = {};
    for (var mi = 0; mi < messages.length; mi++) {
      var message = messages[mi];
      if (!message) continue;
      var candidates = [];
      var attachments = message.attachments || [];
      for (var ai = 0; ai < attachments.length; ai++) {
        var a = attachments[ai];
        if (a && (!a.filename || a.filename.indexOf("SPOILER_") !== 0)) candidates.push(a);
      }
      var embeds = message.embeds || [];
      for (var ei = 0; ei < embeds.length; ei++) {
        var e = embeds[ei];
        if (e && (e.image || e.thumbnail || e.video)) candidates.push(e.image || e.thumbnail || e.video);
      }
      for (var ci = 0; ci < candidates.length; ci++) {
        var n = candidates[ci];
        if (!n) continue;
        var type = ((n.type || n.content_type || "").split("/")[0]);
        if (type) {
          if (isVideo && type !== "video") continue;
          if (!isVideo && type === "video") continue;
        }
        var url = n.proxy_url || n.url || n.src;
        if (!url) continue;
        var extension = n.content_type ? ((n.content_type.split("/")[1] || "").split("+")[0]) : getExtension(url);
        if (extension && (!fileTypes[extension] || settings["galleryFilter_" + extension] === false)) continue;
        if (seen[url]) continue;
        seen[url] = true;
        var label = (n.filename || n.title || n.name || "");
        if (n.width && n.height) label = label ? label + " (" + n.width + "x" + n.height + ")" : String(n.width) + "x" + String(n.height);
        if (!label) label = url;
        out.push({ url: url, label: label });
      }
    }
    return out;
  }
  function gallery(ctx, isVideo) {
    var channelId = ctx && ctx.channelId;
    if (!channelId && phoenix.here) {
      var here = phoenix.here();
      channelId = here && here.channelId;
    }
    if (!channelId) return;
    phoenix.discord.get("/channels/" + channelId + "/messages?limit=50")
      .then(function (res) { return res.json(); })
      .then(function (messages) {
        if (!Array.isArray(messages)) return;
        var images = collectGalleryImages(messages, isVideo);
        if (!images.length) { toastOk("No images in this channel"); return; }
        var options = images.map(function (img) { return img.label; });
        return phoenix.ui.choose({ title: "Image Gallery", options: options }).then(function (index) {
          if (index >= 0 && images[index]) openUrl(images[index].url);
        });
      })
      .catch(function () { /* ignore */ });
  }

  // ---------------------------------------------------------------------------
  // Avatar / icon menu handlers (user, guild, channel).
  // ---------------------------------------------------------------------------
  function avatarUrl(userId, hash) {
    var animated = hash.indexOf("a_") === 0;
    return "https://cdn.discordapp.com/avatars/" + userId + "/" + hash + "." + (animated ? "gif" : "png") + "?size=4096";
  }
  function iconUrl(id, hash) {
    var animated = hash.indexOf("a_") === 0;
    return "https://cdn.discordapp.com/icons/" + id + "/" + hash + "." + (animated ? "gif" : "png") + "?size=4096";
  }
  function fetchUserAvatar(userId) {
    return discordGet("/users/" + userId).then(function (user) {
      return user && user.avatar ? avatarUrl(userId, user.avatar) : null;
    }).catch(function () { return null; });
  }
  function fetchAvatar(ctx, guildSpecific) {
    var userId = ctx && (ctx.userId || ctx.id);
    if (!userId) return Promise.resolve(null);
    if (guildSpecific && ctx.guildId) {
      return discordGet("/guilds/" + ctx.guildId + "/members/" + userId).then(function (member) {
        if (member && member.avatar) return avatarUrl(userId, member.avatar);
        return fetchUserAvatar(userId);
      }).catch(function () { return fetchUserAvatar(userId); });
    }
    return fetchUserAvatar(userId);
  }
  function avatarAction(ctx, action, guildSpecific) {
    fetchAvatar(ctx, guildSpecific).then(function (url) {
      if (!url) return;
      if (action === "copy") { copyText(cleanUrl(url)); toastOk("Link copied"); }
      else if (action === "open") { openUrl(url); }
      else { saveFile(url, "Image"); }
    });
  }
  function fetchGuildIcon(guildId) {
    return discordGet("/guilds/" + guildId).then(function (guild) {
      return guild && guild.icon ? iconUrl(guildId, guild.icon) : null;
    }).catch(function () { return null; });
  }
  function iconAction(ctx, action) {
    var guildId = ctx && (ctx.guildId || ctx.id);
    if (!guildId) return;
    fetchGuildIcon(guildId).then(function (url) {
      if (!url) return;
      if (action === "copy") { copyText(cleanUrl(url)); toastOk("Link copied"); }
      else if (action === "open") { openUrl(url); }
      else { saveFile(url, "Image"); }
    });
  }
  function fetchGroupIcon(channelId) {
    return discordGet("/channels/" + channelId).then(function (channel) {
      if (channel && channel.type === 3 && channel.icons && channel.icons.length) return iconUrl(channelId, channel.icons[0]);
      return null;
    }).catch(function () { return null; });
  }
  function groupIconAction(ctx, action) {
    var channelId = ctx && (ctx.channelId || ctx.id);
    if (!channelId) return;
    fetchGroupIcon(channelId).then(function (url) {
      if (!url) return; // not a group DM — silently no-op
      if (action === "copy") { copyText(cleanUrl(url)); toastOk("Link copied"); }
      else if (action === "open") { openUrl(url); }
      else { saveFile(url, "Image"); }
    });
  }

  // ---------------------------------------------------------------------------
  // Menu registration.
  // ---------------------------------------------------------------------------
  var removers = [];

  function buildChildren(typeWord, isVideo) {
    var children = [];
    children.push({
      label: "Copy Link",
      visible: function (ctx) { var m = getMedia(ctx); return !!(m && m.original && m.original.indexOf("data:") !== 0); },
      onPress: function (ctx) { copyLink(ctx); }
    });
    children.push({
      label: "Copy Media Link",
      visible: function (ctx) { var m = getMedia(ctx); return !!(m && m.file && m.original && m.file !== m.original && m.original.indexOf("data:") !== 0); },
      onPress: function (ctx) { copyMediaLink(ctx); }
    });
    children.push({
      label: "Open Link",
      visible: function (ctx) { var m = getMedia(ctx); return !!(m && m.original && m.original.indexOf("data:") !== 0); },
      onPress: function (ctx) { openLink(ctx); }
    });
    children.push({
      label: labels.context_copy.replace("{{var0}}", typeWord),
      visible: function (ctx) { var m = getMedia(ctx); return !!(m && isValid(m.file, "copyable")); },
      onPress: function (ctx) { copyImage(ctx); }
    });
    children.push({
      label: labels.context_view.replace("{{var0}}", typeWord),
      visible: function (ctx) { return !!getMedia(ctx); },
      onPress: function (ctx) { viewImage(ctx); }
    });
    children.push({
      label: labels.context_saveas.replace("{{var0}}", typeWord),
      visible: function (ctx) { return !!getMedia(ctx); },
      onPress: function (ctx) { saveImage(ctx); }
    });
    children.push({
      label: "Image Gallery",
      visible: function () { return settings.viewer_galleryMode; },
      onPress: function (ctx) { gallery(ctx, isVideo); }
    });
    var enabled = [];
    for (var i = 0; i < engineKeys.length; i++) {
      if (settings["engine_" + engineKeys[i]]) enabled.push(engineKeys[i]);
    }
    var searchable = function (ctx) { var m = getMedia(ctx); return !!(m && m.original && isValid(m.original, "searchable")); };
    if (enabled.length === 1) {
      children.push({
        label: labels.context_searchwith.replace("{{var0}}", typeWord).replace("...", engines[enabled[0]].name),
        visible: searchable,
        onPress: function (ctx) { searchWith(ctx, enabled[0]); }
      });
    } else if (enabled.length > 1) {
      for (var j = 0; j < enabled.length; j++) {
        (function (key) {
          children.push({
            label: labels.context_searchwith.replace("{{var0}}", typeWord).replace("...", engines[key].name),
            visible: searchable,
            onPress: function (ctx) { searchWith(ctx, key); }
          });
        })(enabled[j]);
      }
      children.push({
        label: labels.context_searchwith.replace("{{var0}}", typeWord).replace("...", "All"),
        danger: true,
        visible: searchable,
        onPress: function (ctx) { searchAll(ctx); }
      });
    }
    return children;
  }

  function registerMessageActions() {
    if (!phoenix.ui || !phoenix.ui.addMessageAction) return;
    removers.push(phoenix.ui.addMessageAction({
      label: labels.context_imageactions,
      visible: function (ctx) { if (!ctx || !ctx.message) return false; return scanMedia(ctx.message).hasImage; },
      onPress: function (ctx) { var m = getMedia(ctx); if (m) openUrl(m.original || m.file); },
      children: buildChildren("Image", false)
    }));
    removers.push(phoenix.ui.addMessageAction({
      label: labels.context_videoactions,
      visible: function (ctx) { if (!ctx || !ctx.message) return false; return scanMedia(ctx.message).hasVideo; },
      onPress: function (ctx) { var m = getMedia(ctx); if (m) openUrl(m.original || m.file); },
      children: buildChildren("Video", true)
    }));
  }

  function registerMenuActions() {
    if (!phoenix.ui || !phoenix.ui.addMenuAction) return;
    removers.push(phoenix.ui.addMenuAction({
      target: "user",
      label: "User Avatars",
      visible: function () { return settings.places_userAvatars; },
      children: [
        { label: "Copy Avatar Link", onPress: function (ctx) { avatarAction(ctx, "copy", false); } },
        { label: "Open Avatar", onPress: function (ctx) { avatarAction(ctx, "open", false); } },
        { label: "Save Avatar", onPress: function (ctx) { avatarAction(ctx, "save", false); } },
        { label: "Copy Guild Avatar Link", visible: function (ctx) { return !!(ctx && ctx.guildId); }, onPress: function (ctx) { avatarAction(ctx, "copy", true); } }
      ]
    }));
    removers.push(phoenix.ui.addMenuAction({
      target: "guild",
      label: "Server Icons",
      visible: function () { return settings.places_guildIcons; },
      children: [
        { label: "Copy Server Icon Link", onPress: function (ctx) { iconAction(ctx, "copy"); } },
        { label: "Open Server Icon", onPress: function (ctx) { iconAction(ctx, "open"); } },
        { label: "Save Server Icon", onPress: function (ctx) { iconAction(ctx, "save"); } }
      ]
    }));
    removers.push(phoenix.ui.addMenuAction({
      target: "channel",
      label: "Group Icons",
      visible: function () { return settings.places_groupIcons; },
      children: [
        { label: "Copy Group Icon Link", onPress: function (ctx) { groupIconAction(ctx, "copy"); } },
        { label: "Open Group Icon", onPress: function (ctx) { groupIconAction(ctx, "open"); } },
        { label: "Save Group Icon", onPress: function (ctx) { groupIconAction(ctx, "save"); } }
      ]
    }));
  }

  function registerAvatarViewer() {
    if (!phoenix.ui || !phoenix.ui.unlockAvatarViewer) return;
    var unlock = phoenix.ui.unlockAvatarViewer();
    if (unlock) removers.push(unlock);
  }

  function resolveLocale() {
    if (!phoenix.discord || !phoenix.discord.me) return Promise.resolve("en");
    var mePromise = phoenix.discord.me().then(function (user) {
      return user && user.locale ? user.locale : "en";
    }).catch(function () { return "en"; });
    var timeout = phoenix.sleep(4000).then(function () { return "en"; });
    return Promise.race([mePromise, timeout]);
  }

  resolveLocale().then(function (locale) {
    labels = labelSets[locale] || labelSets.en;
    registerMessageActions();
    registerMenuActions();
    registerAvatarViewer();
  });

  phoenix.onUnload(function () {
    for (var i = 0; i < removers.length; i++) {
      try { removers[i](); } catch (e) { /* ignore */ }
    }
    removers.length = 0;
  });
})();