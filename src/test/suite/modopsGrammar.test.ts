import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { Registry, parseRawGrammar, IGrammar, INITIAL, IToken, IOnigLib } from 'vscode-textmate';

// Use the Node entry points without importing the package's browser-only DOM
// overloads into the extension host's TypeScript globals.
const oniguruma = require('vscode-oniguruma') as IOnigLib & { loadWASM(data: Uint8Array): Promise<void> };

suite('ModOps syntax grammar', () => {
  let grammar: IGrammar, registry: Registry;
  suiteSetup(async () => {
    await oniguruma.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));
    const file = path.resolve(__dirname, '../../../languages/modops.tmLanguage.json');
    registry = new Registry({
      onigLib: Promise.resolve(oniguruma),
      loadGrammar: async scope => scope === 'text.xml.modops' ? parseRawGrammar(fs.readFileSync(file, 'utf8'), file) : null
    });
    grammar = (await registry.loadGrammar('text.xml.modops'))!;
  });
  suiteTeardown(() => registry?.dispose());

  function tokenize(source: string) {
    let stack = INITIAL;
    const lines = source.split('\n');
    const tokens = lines.map(line => { const result = grammar.tokenizeLine(line, stack); stack = result.ruleStack; return result.tokens; });
    return { lines, tokens, depth: stack.depth };
  }
  function scopes(result: ReturnType<typeof tokenize>, line: number, text: string): string[] {
    const offset = result.lines[line].indexOf(text);
    assert.ok(offset >= 0, `Missing ${text} on line ${line}`);
    return result.tokens[line].find((token: IToken) => token.startIndex <= offset && offset < token.endIndex)!.scopes;
  }
  const keyword = (result: ReturnType<typeof tokenize>, line: number, name: string) =>
    assert.ok(scopes(result, line, name).includes('keyword.control'), `Expected ${name} keyword on line ${line}: ${scopes(result, line, name)}`);

  test('a multiline self-closing ModOp does not consume its following sibling', () => {
    const result = tokenize(`<ModOps>
  <Group Condition="!//InfoTipData[Guid='500038']">
    <ModOp Type="remove"
      Path="//InfoTipData[Guid='500038']/InfoElement[SubText/TextGUID='13554']" />
    <ModOp Type="addPrevSibling"
      Path="//InfoTipData[Guid='500038']/InfoElement[1]">
      <InfoElement />
    </ModOp>
    <ModOp Type="remove" />
  </Group>
</ModOps>`);
    for (const line of [2, 4, 7, 8]) { keyword(result, line, 'ModOp'); }
    assert.ok(scopes(result, 6, 'InfoElement').includes('entity.name.tag.localname.xml'));
    assert.strictEqual(result.depth, 1);
  });
  test('quoted delimiters do not decide whether an operation is self-closing', () => {
    const result = tokenize(`<ModOps>
<ModOp Type="replace" Path="//Value[Text='literal /> and >']">
  <Value Text="another /> delimiter" />
  literal /> text
  <![CDATA[ </ModOp> /> ]]>
</ModOp>
<ModOp Type="remove" Path='//Value[Text="/>"]'
 />
<ModOp Type="remove"/>
</ModOps>`);
    for (const line of [1, 5, 6, 8]) { keyword(result, line, 'ModOp'); }
    assert.ok(scopes(result, 1, 'literal').includes('string.quoted.double.xml'));
    assert.ok(scopes(result, 4, 'ModOp').includes('string.unquoted.cdata.xml'));
    assert.strictEqual(result.depth, 1);
  });
  test('multiline and compact Group, Asset and Include controls preserve their siblings', () => {
    const result = tokenize(`<ModOps>
<Group Condition="condition"
 />
<Group>
  <Include File="parts/a.include.xml"
  />
  <Asset GUID="123"
  />
  <Asset GUID="456">
    <Values><Other /></Values>
  </Asset>
  <ModOp Type="add"><Asset><Values/></Asset></ModOp>
  <Group/>
  <Include/>
  <Asset/>
  <ModOp/>
</Group>
</ModOps>`);
    for (const [line, name] of [[1,'Group'],[3,'Group'],[4,'Include'],[6,'Asset'],[8,'Asset'],[10,'Asset'],[11,'ModOp'],[12,'Group'],[13,'Include'],[14,'Asset'],[15,'ModOp'],[16,'Group']] as const) { keyword(result, line, name); }
    const assetOffset = result.lines[11].indexOf('<Asset>') + 1;
    assert.ok(result.tokens[11].find(t => t.startIndex <= assetOffset && assetOffset < t.endIndex)!.scopes.includes('entity.name.tag.localname.xml'), 'Asset payloads remain ordinary XML');
    assert.strictEqual(result.depth, 1);
  });
  test('comments do not introduce control elements or close their parent', () => {
    const result = tokenize('<ModOps>\n<Group>\n<!-- <ModOp Type="remove" /> </Group> -->\n<ModOp Type="add"><Value/></ModOp>\n</Group>\n</ModOps>');
    assert.ok(scopes(result, 2, 'ModOp').includes('comment.block.xml'));
    keyword(result, 3, 'ModOp'); keyword(result, 4, 'Group');
    assert.strictEqual(result.depth, 1);
  });
  test('empty paired control elements close before same-line siblings', () => {
    const result = tokenize('<ModOps><Group></Group><Asset></Asset><Include></Include><ModOp></ModOp><ModOp Type="add"><Value/></ModOp></ModOps>');
    const line = result.lines[0];
    for (const match of line.matchAll(/<\/?(ModOps|Group|Asset|Include|ModOp)(?=[\s>])/g)) {
      const offset = match.index! + (match[0].startsWith('</') ? 2 : 1);
      assert.ok(result.tokens[0].find(t => t.startIndex <= offset && offset < t.endIndex)!.scopes.includes('keyword.control'), match[0]);
    }
    assert.strictEqual(result.depth, 1);
  });
});
