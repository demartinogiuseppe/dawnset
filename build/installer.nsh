; Dawnset: aggiunte all'installatore di electron-builder (package.json, build.nsis.include)
; La lingua scelta nella prima finestra dell'installazione ($LANGUAGE, numero di lingua di Windows) va in
; resources\lingua-installazione.txt: Dawnset la legge al primo avvio (i18n-main.js, installerLang) e la usa finché
; non se ne sceglie un'altra nelle Impostazioni. In silenzio (/S, anche negli aggiornamenti) non c'è la finestra e $LANGUAGE
; varrebbe la prima lingua della lista (italiano): il file non si scrive e Dawnset prende la lingua di Windows.
!macro customInstall
  IfSilent dawnset_lingua_fatta
  FileOpen $0 "$INSTDIR\resources\lingua-installazione.txt" w
  FileWrite $0 "$LANGUAGE"
  FileClose $0
  dawnset_lingua_fatta:
!macroend
