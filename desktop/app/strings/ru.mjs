// The desktop app's own texts in ru (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Открыть',
  openInBrowser: 'Открыть в браузере',
  retryNow: 'Повторить сейчас',
  startAtLogin: 'Запускать при входе',
  quit: 'Выйти',
  unsavedQuit: 'Есть несохранённый текст. Всё равно выйти?',
  unsavedQuitDetail:
    'Выход остановит доску. Отмена оставит приложение и доску работающими, текст останется в окне.',
  cancel: 'Отмена',
  openSettings: 'Открыть файл настроек',
  openLogs: 'Открыть папку логов',
  chooseFolder: 'Выберите папку',
  openHome: 'Открыть папку приложения',
  startAtLoginFailed: 'Не удалось изменить запуск при входе.',
  cannotStart: 'Доска не может запуститься.',
  settingsInvalid: 'Настройки доски недопустимы.',
  homeUnusable:
    'Папку приложения {{home}} нельзя использовать: {{error}}\n\nУкажите в AGENT_BOARD_HOME папку, в которую можно писать, или уберите переменную, чтобы использовать папку по умолчанию.',
  homeLine: '{{error}}\n\nПапка приложения: {{home}}',
  dataFolderUnusable:
    'Её папку данных {{dir}} нельзя использовать: {{error}}\n\nУкажите другой DATA_DIR в {{file}} или в окружении и снова запустите приложение.',
  logsLine: '{{detail}}\n\nЛоги: {{logs}}',
  stopped: 'Доска остановилась.',
  restartedTimes_one: ' Её запускали заново {{count}} раз.',
  restartedTimes_few: ' Её запускали заново {{count}} раза.',
  restartedTimes_many: ' Её запускали заново {{count}} раз.',
  restartedTimes_other: ' Её запускали заново {{count}} раза.',
  noOutput: '(нет вывода)',
  exitedSignal: 'Она была завершена сигналом {{signal}} в {{time}}.',
  exitedCode: 'Она завершилась с кодом {{code}} в {{time}}.',
  tooOld:
    'Этот Linux слишком старый для CrossBoard. Доске нужна glibc {{needed}} или новее, а в этой системе glibc {{system}}, поэтому доска здесь не запустится. Установите CrossBoard на более новый выпуск Linux с glibc {{needed}} или новее.',
  exited: 'Она завершилась в {{time}}.',
  reasonCode: 'код выхода {{code}}',
  reasonSignal: 'сигнал {{signal}}',
  reasonNone: 'нет кода выхода',
  tipRestarting: '{{name}}: перезапуск доски ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (перезапущена в {{time}} после: {{reason}})',
  notifyRestarted: 'Доска перезапущена ({{reason}}).',
  didNotStart: 'Доска не запустилась.',
  didNotAnswer: 'Она не ответила на {{url}} за минуту.',
  unreachableHeading: 'Доска по адресу <code>{{address}}</code> недоступна.',
  unreachableBody:
    'Доска работает на другом компьютере: проверьте, что этот в сети и что доска там запущена. Приложение пробует снова само, а {{retry}} пробует сразу.',
  updateAvailable: '{{name}} {{version}} доступна',
  updateNotifyLocal:
    'Откройте, чтобы узнать, что изменилось, и установите её в разделе «Настройки», «Обновления».',
  updateNotifyDownload:
    'Эта копия не может установить обновление сама: скачайте новую версию со страницы релиза.',
  updateNotifyRemote:
    'Откройте страницу выпуска, чтобы узнать, что изменилось. Доска, которую показывает это приложение, обновляется там, где она работает.',
}
