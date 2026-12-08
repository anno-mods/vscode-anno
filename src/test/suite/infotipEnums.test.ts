import * as assert from 'assert';
import { collectInfoTipEnumAnnotations } from '../../languages/xml/infotipEnums';
import { parseXml } from '../../languages/xml/assetContext';
import { isAnnoXml, isPatchXml } from '../../editor/formats';

const labels = (source: string, fileName = '/mod/data/infotips/export.bin.xml', scheme = 'file') =>
  collectInfoTipEnumAnnotations({ fileName, uri: { scheme } as any }, parseXml(source));

suite('Anno 1800 InfoTip enum annotations', () => {
  test('uses the 1800 element meanings instead of the differently numbered 117 enum', () => {
    const source = '<InfoElement><ElementType>8</ElementType><InfoElement><ElementType>4</ElementType></InfoElement></InfoElement>';
    const result = labels(source);
    assert.deepStrictEqual(result.map(t => t.name), ['Container', 'IconTextValue']);
    assert.strictEqual(source.slice(result[0].start, result[0].end), '<ElementType>8</ElementType>');
  });
  test('distinguishes visibility types and labels nested numeric wrappers only once', () => {
    const source = '<InfoElement><ElementType>1</ElementType><VisibilityElement><ElementType><ElementType>2</ElementType></ElementType><OperatorType><OperatorType>1</OperatorType></OperatorType><VisibilityElement><ElementType><ElementType>1</ElementType></ElementType><OperatorType /></VisibilityElement></VisibilityElement></InfoElement>';
    assert.deepStrictEqual(labels(source).map(t => t.name), ['Headline', 'Group', 'Or', 'Condition', 'And']);
  });
  test('handles numeric CDATA, multiline values and empty zero defaults', () => {
    assert.deepStrictEqual(labels('<VisibilityElement><ElementType/><OperatorType>\n<![CDATA[+1]]>\n</OperatorType></VisibilityElement>').map(t => t.name), ['None', 'Or']);
  });
  test('labels all documented comparisons and result types, including wrappers and defaults', () => {
    const source = '<VisibilityElement>' + [0,1,2,3,4,5].map(n => `<CompareOperator><CompareOperator>${n}</CompareOperator></CompareOperator>`).join('')
      + [0,1,2].map(n => `<ResultType>${n}</ResultType>`).join('') + '<CompareOperator/><ResultType/></VisibilityElement>';
    assert.deepStrictEqual(labels(source).map(t => t.name), ['Equal', 'NotEqual', 'LessThan', 'LessThanOrEqual', 'GreaterThanOrEqual', 'GreaterThan', 'Bool', 'Int', 'Float', 'Equal', 'Bool']);
    assert.deepStrictEqual(labels('<VisibilityElement><CompareOperator>6</CompareOperator><ResultType>99</ResultType><ResultType><ModValue Option="result"/></ResultType></VisibilityElement>'), []);
    assert.deepStrictEqual(labels('<InfoElement><CompareOperator>1</CompareOperator><ResultType>1</ResultType></InfoElement>'), []);
  });
  test('labels comparison and result scalar patches without confusing unrelated selectors', () => {
    assert.deepStrictEqual(labels('<ModOps><ModOp Type="replace" Path="//VisibilityElement/CompareOperator/CompareOperator">5</ModOp><ModOp Type="replace" Path="//VisibilityElement/ResultType/ResultType">1</ModOp><ModOp Type="replace" Path="//Other/ResultType">1</ModOp></ModOps>').map(t => t.name), ['GreaterThan', 'Int']);
  });
  test('detects InfoTip includes at every depth with POSIX and Windows paths', () => {
    const source = '<ModOps><ModOp Type="add"><InfoElement><ElementType>8</ElementType><VisibilityElement><CompareOperator/><ResultType/></VisibilityElement></InfoElement></ModOp></ModOps>';
    for (const fileName of ['/mod/data/infotips/part.include.xml', '/mod/data/infotips/menu/nested/part.include.xml', 'C:\\mods\\data\\infotips\\menu\\nested\\part.include.xml']) {
      const document: any = { fileName, languageId: 'xml', uri: { scheme: 'file' }, lineCount: 1, lineAt: () => ({ text: source }) };
      assert.strictEqual(isAnnoXml(document), true, fileName);
      assert.strictEqual(isPatchXml(document), true, fileName);
      assert.deepStrictEqual(labels(source, fileName).map(t => t.name), ['Container', 'Equal', 'Bool'], fileName);
    }
    assert.deepStrictEqual(labels(source, '/mod/data/other/part.include.xml'), []);
  });
  test('leaves unknown values, substitutions, comments and incomplete edits unlabelled', () => {
    const source = '<InfoElement><!-- <ElementType>8</ElementType> --><ElementType>999</ElementType><ElementType>-1</ElementType><ElementType>1.5</ElementType><ElementType>Container</ElementType><ElementType><ModValue Option="type"/></ElementType><ElementType>8';
    assert.deepStrictEqual(labels(source), []);
  });
  test('recognizes InfoTip patch includes and read-only InfoTip documents', () => {
    assert.deepStrictEqual(labels('<ModOps><ModOp Path="//InfoTipData[Guid=\'123\']/InfoElement"><InfoElement><ElementType>8</ElementType></InfoElement></ModOp></ModOps>', '/mod/patch.include.xml').map(t => t.name), ['Container']);
    assert.deepStrictEqual(labels('<InfoElement><ElementType>8</ElementType></InfoElement>', '/123', 'annoinfotip7').map(t => t.name), ['Container']);
  });
  test('does not guess from field names in unrelated asset properties', () => {
    assert.deepStrictEqual(labels('<Asset><Values><InfoElement><ElementType>8</ElementType></InfoElement><VisibilityElement><OperatorType>1</OperatorType></VisibilityElement></Values></Asset>', '/mod/assets.xml'), []);
    assert.deepStrictEqual(labels('<Other><ElementType>8</ElementType><OperatorType>1</OperatorType></Other>'), []);
  });
  test('labels scalar replacements and enum fields added to an explicit selector', () => {
    const source = `<ModOps><ModOp Type="replace" Path="//InfoTipData[Guid='1']/InfoElement/ElementType">8</ModOp><ModOp Type="replace" Path="//VisibilityElement/OperatorType/OperatorType">1</ModOp><ModOp Type="add" Path="//VisibilityElement"><OperatorType/></ModOp></ModOps>`;
    assert.deepStrictEqual(labels(source).map(t => t.name), ['Container', 'Or', 'And']);
    assert.deepStrictEqual(labels('<ModOps><ModOp Type="remove" Path="//VisibilityElement/OperatorType"/></ModOps>'), []);
  });
});
