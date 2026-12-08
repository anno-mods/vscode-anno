import AnnoXml from './annoXml';

/** Shared CFG variant edits for conversion and in-memory previews. */
export function applyCfgModifications(xml: AnnoXml, modifications: any[] | undefined, warn: (message: string) => void) {
  if (!modifications) { return; }
  if (!Array.isArray(modifications)) { throw new Error('Variant modifications must be a list'); }
  for (const modification of modifications) {
    if (modification.xpath) {
      const { xpath, ...values } = modification;
      if (!xml.set(xpath, values, { all: true, keepUnderscore: true })) { warn(`cannot find ${xpath}`); }
    } else if (modification['xpath-add']) {
      const parent = xml.findElement(modification['xpath-add']);
      if (!parent) { warn(`cannot find ${modification['xpath-add']}`); continue; }
      for (const child of Object.keys(modification)) {
        if (child !== 'xpath-add') { parent.createChild(child).set(modification[child], { keepUnderscore: true }); }
      }
    } else if (modification['xpath-remove']) {
      xml.remove(modification['xpath-remove']);
    }
  }
}
