// The app and its website share one sorting engine, one set of colours and the same fonts.
// When the website sits next to this folder, this copies them in, so both always run the same engine.
// In a copy of the app on its own there is nothing to do: the shared files are already here.
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
if (existsSync(at('../../engine/rules.js')) && existsSync(at('../../public/css/tokens.css'))) {
  mkdirSync(at('../src/engine/'), { recursive: true });
  mkdirSync(at('../src/ui/shared/'), { recursive: true });
  copyFileSync(at('../../engine/rules.js'), at('../src/engine/rules.js'));
  copyFileSync(at('../../public/css/tokens.css'), at('../src/ui/shared/tokens.css'));
  cpSync(at('../../public/fonts/'), at('../src/ui/shared/fonts/'), { recursive: true });
}
