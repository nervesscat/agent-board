// The desktop app's own texts in pl (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Otwórz',
  openInBrowser: 'Otwórz w przeglądarce',
  retryNow: 'Spróbuj teraz',
  startAtLogin: 'Uruchamiaj przy logowaniu',
  quit: 'Zakończ',
  unsavedQuit: 'Niezapisany tekst. Zakończyć mimo to?',
  unsavedQuitDetail:
    'Zakończ zatrzyma tablicę. Anuluj zostawi aplikację i tablicę działające, a tekst zostanie w oknie.',
  cancel: 'Anuluj',
  openSettings: 'Otwórz plik ustawień',
  openLogs: 'Otwórz folder logów',
  chooseFolder: 'Wybierz folder',
  openHome: 'Otwórz folder aplikacji',
  startAtLoginFailed: 'Nie udało się zmienić uruchamiania przy logowaniu.',
  cannotStart: 'Tablica nie może się uruchomić.',
  settingsInvalid: 'Ustawienia tablicy są nieprawidłowe.',
  homeUnusable:
    'Folder aplikacji {{home}} nie może być użyty: {{error}}\n\nUstaw AGENT_BOARD_HOME na folder, do którego można zapisywać, albo usuń tę zmienną, aby użyć domyślnego.',
  homeLine: '{{error}}\n\nFolder aplikacji: {{home}}',
  dataFolderUnusable:
    'Jej folder danych {{dir}} nie może być użyty: {{error}}\n\nUstaw inny DATA_DIR w {{file}} lub w środowisku i uruchom aplikację ponownie.',
  logsLine: '{{detail}}\n\nLogi: {{logs}}',
  stopped: 'Tablica się zatrzymała.',
  restartedTimes_one: ' Uruchomiono ją ponownie {{count}} raz.',
  restartedTimes_few: ' Uruchomiono ją ponownie {{count}} razy.',
  restartedTimes_many: ' Uruchomiono ją ponownie {{count}} razy.',
  restartedTimes_other: ' Uruchomiono ją ponownie {{count}} razy.',
  noOutput: '(brak wyjścia)',
  exitedSignal: 'Została zabita sygnałem {{signal}} o {{time}}.',
  exitedCode: 'Zakończyła się kodem {{code}} o {{time}}.',
  tooOld:
    'Ten Linux jest za stary dla CrossBoard. Tablica potrzebuje glibc {{needed}} lub nowszego, a ten system ma glibc {{system}}, więc nie może tu wystartować. Zainstaluj CrossBoard w nowszej wersji Linuksa z glibc {{needed}} lub nowszym.',
  exited: 'Zakończyła się o {{time}}.',
  reasonCode: 'kod wyjścia {{code}}',
  reasonSignal: 'sygnał {{signal}}',
  reasonNone: 'brak kodu wyjścia',
  tipRestarting: '{{name}}: ponowne uruchamianie tablicy ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (uruchomiona ponownie o {{time}} po: {{reason}})',
  notifyRestarted: 'Tablica uruchomiła się ponownie ({{reason}}).',
  didNotStart: 'Tablica się nie uruchomiła.',
  didNotAnswer: 'Nie odpowiedziała pod {{url}} w ciągu minuty.',
  unreachableHeading: 'Tablica pod <code>{{address}}</code> jest nieosiągalna.',
  unreachableBody:
    'Tablica działa na innym komputerze: sprawdź, czy ten jest online i czy tablica tam działa. Aplikacja próbuje ponownie sama, a {{retry}} próbuje od razu.',
  updateAvailable: '{{name}} {{version}} jest dostępny',
  updateNotifyLocal: 'Otwórz, aby zobaczyć, co się zmieniło, i zainstaluj w Ustawieniach, Aktualizacje.',
  updateNotifyDownload:
    'Ta kopia nie może sama zainstalować aktualizacji: pobierz nową wersję ze strony wydania.',
  updateNotifyRemote:
    'Otwórz stronę wydania, aby zobaczyć, co się zmieniło. Tablicę, którą pokazuje ta aplikacja, aktualizuje się tam, gdzie działa.',
}
