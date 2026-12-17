import { definePlugin } from 'nitro'

import { captureCrash } from '../bugReports'
import { logProcessEnd } from '../processLog'

// How the server ends leaves a line on stderr: the signal it was sent, an error that escaped, its exit. An escaped
// error is also a crash report when the person turned reports on (bugReports.ts); nothing is written or sent otherwise.
export default definePlugin(() => {
  logProcessEnd(undefined, (err) => {
    void captureCrash(err)
  })
})
