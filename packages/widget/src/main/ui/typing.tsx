// SPDX-License-Identifier: MIT
import { t } from '../i18n';

export function Typing({
  checkingTool = false,
  agent = false,
}: {
  checkingTool?: boolean;
  agent?: boolean;
}) {
  return (
    <div class="ailoom-typing" role="status">
      {t(agent ? 'agentTyping' : checkingTool ? 'checking' : 'typing')}
    </div>
  );
}
