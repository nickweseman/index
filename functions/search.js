import { BUILD } from '../src/build.generated.js';
import { renderSearch } from '../src/search/web.js';

export const onRequestGet = () => renderSearch(BUILD);
