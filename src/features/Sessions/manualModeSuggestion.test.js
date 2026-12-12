import {manualModeSuggestion} from './manualModeSuggestion';
test('A6 advisory bounded to explicit draft intent',()=>{
 expect(manualModeSuggestion('Просто хочу выговориться, без советов','coach')).toMatchObject({method:'support',configuredMode:'coach'});
 expect(manualModeSuggestion('Составь мне план','account','support')).toMatchObject({method:'coach'});
 expect(manualModeSuggestion('Сравни варианты','coach')).toMatchObject({method:'analytic'});
 for(const mode of ['auto','support','reflection','companion',null,'account'])expect(manualModeSuggestion('Просто хочу выговориться, без советов',mode)).toBeNull();
 expect(manualModeSuggestion('Не уверен, почему мне тяжело','coach')).toBeNull();
});
