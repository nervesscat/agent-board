// The desktop app's own texts in es (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Abrir',
  openInBrowser: 'Abrir en el navegador',
  retryNow: 'Reintentar ahora',
  startAtLogin: 'Iniciar con el sistema',
  quit: 'Salir',
  unsavedQuit: 'Hay texto sin guardar. ¿Salir de todos modos?',
  unsavedQuitDetail:
    'Salir detiene el tablero. Cancelar deja la app y el tablero en marcha, y el texto sigue en la ventana.',
  cancel: 'Cancelar',
  openSettings: 'Abrir el archivo de ajustes',
  openLogs: 'Abrir la carpeta de registros',
  chooseFolder: 'Elegir una carpeta',
  openHome: 'Abrir la carpeta de la app',
  startAtLoginFailed: 'No se pudo cambiar el inicio con el sistema.',
  cannotStart: 'El tablero no puede iniciarse.',
  settingsInvalid: 'Los ajustes del tablero no son válidos.',
  homeUnusable:
    'La carpeta de la app {{home}} no se puede usar: {{error}}\n\nEstablece AGENT_BOARD_HOME en una carpeta donde se pueda escribir, o quítalo para usar la predeterminada.',
  homeLine: '{{error}}\n\nLa carpeta de la app: {{home}}',
  dataFolderUnusable:
    'Su carpeta de datos {{dir}} no se puede usar: {{error}}\n\nEstablece otro DATA_DIR en {{file}}, o en el entorno, y vuelve a iniciar la app.',
  logsLine: '{{detail}}\n\nRegistros: {{logs}}',
  stopped: 'El tablero se detuvo.',
  restartedTimes_one: ' Se inició de nuevo {{count}} vez.',
  restartedTimes_other: ' Se inició de nuevo {{count}} veces.',
  noOutput: '(sin salida)',
  exitedSignal: 'Lo terminó la señal {{signal}} a las {{time}}.',
  exitedCode: 'Terminó con el código {{code}} a las {{time}}.',
  tooOld:
    'Este Linux es demasiado antiguo para CrossBoard. El tablero necesita glibc {{needed}} o superior, y este sistema tiene glibc {{system}}, así que no puede iniciarse aquí. Instale CrossBoard en una versión más reciente de Linux con glibc {{needed}} o superior.',
  exited: 'Terminó a las {{time}}.',
  reasonCode: 'código de salida {{code}}',
  reasonSignal: 'señal {{signal}}',
  reasonNone: 'sin código de salida',
  tipRestarting: '{{name}}: reiniciando el tablero ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (reiniciado a las {{time}} tras {{reason}})',
  notifyRestarted: 'El tablero se reinició ({{reason}}).',
  didNotStart: 'El tablero no se inició.',
  didNotAnswer: 'No respondió en {{url}} en un minuto.',
  unreachableHeading: 'No se puede llegar al tablero en <code>{{address}}</code>.',
  unreachableBody:
    'El tablero se ejecuta en otra máquina: comprueba que esta tenga conexión y que el tablero esté en marcha allí. La app lo reintenta sola, y {{retry}} lo intenta al instante.',
  updateAvailable: '{{name}} {{version}} está disponible',
  updateNotifyLocal: 'Ábrelo para ver qué cambió e instálalo desde Ajustes, Actualizaciones.',
  updateNotifyDownload:
    'Esta copia no puede instalar actualizaciones por sí misma: descarga la nueva versión desde la página de la versión.',
  updateNotifyRemote:
    'Abre la página de la versión para ver qué cambió. El tablero que muestra esta app se actualiza donde se ejecuta.',
}
