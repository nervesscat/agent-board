// The desktop app's own texts in de (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Öffnen',
  openInBrowser: 'Im Browser öffnen',
  retryNow: 'Jetzt wiederholen',
  startAtLogin: 'Bei Anmeldung starten',
  quit: 'Beenden',
  unsavedQuit: 'Es gibt noch ungespeicherten Text. Trotzdem beenden?',
  unsavedQuitDetail:
    'Beenden stoppt das Board. Abbrechen lässt die App und das Board laufen, der Text bleibt im Fenster.',
  cancel: 'Abbrechen',
  openSettings: 'Einstellungsdatei öffnen',
  openLogs: 'Log-Ordner öffnen',
  chooseFolder: 'Ordner auswählen',
  openHome: 'App-Ordner öffnen',
  startAtLoginFailed: 'Der Start bei der Anmeldung ließ sich nicht ändern.',
  cannotStart: 'Das Board kann nicht starten.',
  settingsInvalid: 'Die Einstellungen des Boards sind ungültig.',
  homeUnusable:
    'Der App-Ordner {{home}} lässt sich nicht verwenden: {{error}}\n\nSetze AGENT_BOARD_HOME auf einen beschreibbaren Ordner oder entferne die Variable, um den Standard zu nutzen.',
  homeLine: '{{error}}\n\nDer App-Ordner: {{home}}',
  dataFolderUnusable:
    'Sein Datenordner {{dir}} lässt sich nicht verwenden: {{error}}\n\nSetze ein anderes DATA_DIR in {{file}} oder in der Umgebung und starte die App erneut.',
  logsLine: '{{detail}}\n\nLogs: {{logs}}',
  stopped: 'Das Board wurde gestoppt.',
  restartedTimes_one: ' Es wurde {{count}} Mal neu gestartet.',
  restartedTimes_other: ' Es wurde {{count}} Mal neu gestartet.',
  noOutput: '(keine Ausgabe)',
  exitedSignal: 'Es wurde um {{time}} von {{signal}} beendet.',
  exitedCode: 'Es endete um {{time}} mit Code {{code}}.',
  tooOld:
    'Dieses Linux ist zu alt für CrossBoard. Das Board braucht glibc {{needed}} oder neuer, und dieses System hat glibc {{system}}, daher kann es hier nicht starten. Installieren Sie CrossBoard auf einer neueren Linux-Version mit glibc {{needed}} oder neuer.',
  exited: 'Es endete um {{time}}.',
  reasonCode: 'Exit-Code {{code}}',
  reasonSignal: 'Signal {{signal}}',
  reasonNone: 'kein Exit-Code',
  tipRestarting: '{{name}}: Board wird neu gestartet ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (um {{time}} nach {{reason}} neu gestartet)',
  notifyRestarted: 'Das Board wurde neu gestartet ({{reason}}).',
  didNotStart: 'Das Board ist nicht gestartet.',
  didNotAnswer: 'Es hat binnen einer Minute auf {{url}} nicht geantwortet.',
  unreachableHeading: 'Das Board unter <code>{{address}}</code> ist nicht erreichbar.',
  unreachableBody:
    'Das Board läuft auf einem anderen Rechner: Prüfe, ob dieser online ist und das Board dort läuft. Die App versucht es von selbst erneut, und {{retry}} versucht es sofort.',
  updateAvailable: '{{name}} {{version}} ist verfügbar',
  updateNotifyLocal: 'Öffne es, um zu sehen, was neu ist, und installiere es unter Einstellungen, Updates.',
  updateNotifyDownload:
    'Diese Kopie kann Updates nicht selbst installieren: Lade die neue Version auf der Release-Seite herunter.',
  updateNotifyRemote:
    'Öffne die Release-Seite, um zu sehen, was neu ist. Das Board, das diese App zeigt, wird dort aktualisiert, wo es läuft.',
}
