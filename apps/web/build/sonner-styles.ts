import type { Plugin } from 'vite';

/**
 * Sonner 2.0.8 also injects its CSS in JavaScript, which strict style-src blocks.
 * Import its published stylesheet normally and remove only that redundant call.
 * Refuse an unfamiliar package layout on upgrades; never relax the app's CSP.
 */
export function sonnerStyles(): Plugin {
  return {
    name: 'sonner-external-styles',
    enforce: 'pre',
    transform(code, id) {
      if (
        !id
          .replace(/\\/g, '/')
          .split('?')[0]
          ?.endsWith('/node_modules/sonner/dist/index.mjs')
      )
        return;
      const lines = code.split('\n');
      const calls = lines.filter((line) => line.startsWith('__insertCSS('));
      if (calls.length !== 1 || !calls[0]?.endsWith(');'))
        this.error(
          'Sonner stylesheet layout changed. Review the pinned version and external CSS integration.',
        );
      return {
        code: lines
          .filter((line) => !line.startsWith('__insertCSS('))
          .join('\n'),
        map: null,
      };
    },
  };
}
