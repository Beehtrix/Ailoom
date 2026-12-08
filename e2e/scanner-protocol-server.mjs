// SPDX-License-Identifier: AGPL-3.0-only
// Minimal ClamAV INSTREAM test double: the upload E2E verifies application flow, while API
// tests cover malware and unavailable-scanner behavior. This is never used by production.
import net from 'node:net';

net
  .createServer((socket) => {
    let buffered = Buffer.alloc(0);
    let commandRead = false;

    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!commandRead) {
        const terminator = buffered.indexOf(0);
        if (terminator < 0) return;
        const command = buffered.subarray(0, terminator).toString('ascii');
        if (command !== 'zINSTREAM') {
          socket.end('UNKNOWN COMMAND\0');
          return;
        }
        buffered = buffered.subarray(terminator + 1);
        commandRead = true;
      }

      while (buffered.length >= 4) {
        const length = buffered.readUInt32BE(0);
        if (length === 0) {
          socket.end('stream: OK\0');
          return;
        }
        if (buffered.length < length + 4) return;
        buffered = buffered.subarray(length + 4);
      }
    });
  })
  .listen(3310, '0.0.0.0');
