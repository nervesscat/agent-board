// The desktop app's own texts in id (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Buka',
  openInBrowser: 'Buka di browser',
  retryNow: 'Coba lagi sekarang',
  startAtLogin: 'Mulai saat login',
  quit: 'Keluar',
  unsavedQuit: 'Ada teks yang belum disimpan. Tetap keluar?',
  unsavedQuitDetail:
    'Keluar menghentikan papan. Batal membiarkan aplikasi dan papan tetap berjalan, dengan teks tetap di jendela.',
  cancel: 'Batal',
  openSettings: 'Buka file pengaturan',
  openLogs: 'Buka folder log',
  chooseFolder: 'Pilih folder',
  openHome: 'Buka folder aplikasi',
  startAtLoginFailed: 'Pengaturan mulai saat login tidak bisa diubah.',
  cannotStart: 'Papan tidak bisa dimulai.',
  settingsInvalid: 'Pengaturan papan tidak valid.',
  homeUnusable:
    'Folder aplikasi {{home}} tidak bisa dipakai: {{error}}\n\nAtur AGENT_BOARD_HOME ke folder yang bisa ditulisi, atau hapus untuk memakai folder bawaan.',
  homeLine: '{{error}}\n\nFolder aplikasi: {{home}}',
  dataFolderUnusable:
    'Folder datanya {{dir}} tidak bisa dipakai: {{error}}\n\nAtur DATA_DIR lain di {{file}}, atau di environment, lalu mulai aplikasi lagi.',
  logsLine: '{{detail}}\n\nLog: {{logs}}',
  stopped: 'Papan berhenti.',
  restartedTimes_other: ' Papan dimulai ulang {{count}} kali.',
  noOutput: '(tanpa output)',
  exitedSignal: 'Dihentikan oleh {{signal}} pukul {{time}}.',
  exitedCode: 'Keluar dengan kode {{code}} pukul {{time}}.',
  tooOld:
    'Linux ini terlalu lama untuk CrossBoard. Papan membutuhkan glibc {{needed}} atau yang lebih baru, dan sistem ini memiliki glibc {{system}}, jadi papan tidak bisa dijalankan di sini. Pasang CrossBoard di rilis Linux yang lebih baru dengan glibc {{needed}} atau yang lebih baru.',
  exited: 'Keluar pukul {{time}}.',
  reasonCode: 'kode keluar {{code}}',
  reasonSignal: 'sinyal {{signal}}',
  reasonNone: 'tanpa kode keluar',
  tipRestarting: '{{name}}: memulai ulang papan ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (dimulai ulang pukul {{time}} setelah {{reason}})',
  notifyRestarted: 'Papan dimulai ulang ({{reason}}).',
  didNotStart: 'Papan tidak mulai.',
  didNotAnswer: 'Tidak menjawab di {{url}} dalam satu menit.',
  unreachableHeading: 'Papan di <code>{{address}}</code> tidak bisa dijangkau.',
  unreachableBody:
    'Papan berjalan di mesin lain: pastikan mesin ini daring dan papan berjalan di sana. Aplikasi mencoba lagi sendiri, dan {{retry}} mencoba seketika.',
  updateAvailable: '{{name}} {{version}} tersedia',
  updateNotifyLocal: 'Buka untuk melihat perubahannya, lalu pasang dari Pengaturan, Pembaruan.',
  updateNotifyDownload:
    'Salinan ini tidak bisa memasang pembaruan sendiri: unduh versi baru dari halaman rilis.',
  updateNotifyRemote:
    'Buka halaman rilis untuk melihat perubahannya. Papan yang ditampilkan aplikasi ini diperbarui di tempat ia berjalan.',
}
