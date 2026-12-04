'use strict';

// A compilation usually leads with its first song; the rest of its title often
// lists other tracks, the channel or the length of the video.
const themes = [
  [/\bapples?\b/i, 'apple'],
  [/\bbananas?\b/i, 'banana'],
  [/\b(airplanes?|aeroplanes?|planes?)\b/i, 'plane'],
  [/\b(bicycles?|bikes?)\b/i, 'bicycle'],
  [/\bdinosaurs?\b/i, 'dinosaur'],
  [/\b(planets?|rocket|space)\b/i, 'space'],
  [/\b(fish|fishies|crabs?|jellyfish|underwater|swimming)\b/i, 'fish'],
  [/\b(sailboats?|sailor|boats?|sea|beach|bay|ocean)\b/i, 'sailboat'],
  [/\bsharks?\b/i, '2079653665'],
  [/\b(ducks?|ducklings?)\b/i, '2081793137'],
  [/\b(frogs?|leapfrog|tadpoles?)\b/i, '2106776540'],
  [/\b(kittens?|cats?)\b/i, '2081794945'],
  [/\b(puppy|dogs?|bingo|pets?|wag your tail)\b/i, '2082153080'],
  [/\b(bears?|teddy)\b/i, 'bear'],
  [/\b(buses?|bus)\b/i, '2079651205'],
  [/\b(trains?|subway|alligator|crocodile)\b/i, '3312267637'],
  [/\b(trucks?|tractors?|car|cars|vroom|red light)\b/i, 'truck'],
  [/\b(mice|mouse|hickory)\b/i, '2081793139'],
  [/\b(birds?|birdie|swallow|sparrows?|redbreast|wings)\b/i, '1451401297'],
  [/\bmonkeys?\b/i, 'monkey'],
  [/\b(animals?|zoo|jungle|elephants?|camel)\b/i, 'animals'],
  [/\b(farm\w*|chicks?|hens?|rooster|lambs?|cow|macdonald|mcdonald)\b/i, '2082151367'],
  [/\bspiders?\b/i, 'spider'],
  [/\b(bees?|beehive|bumblebees?)\b/i, 'bee'],
  [/\b(butterfl\w+|ladybugs?|insects?|ants?)\b/i, '3358694566'],
  [/\bsnow\w*\b/i, 'snow'],
  [/\b(tree\s+hunt|christmas|santa|s-a-n-t-a|c-h-r-i-s-t-m-a-s|reindeer|elves|north pole|jingle|caroling|housetop|silent night)\b/i, 'tree'],
  [/\b(halloween|monsters?|trick or treat|spooky|ghosts?|pumpkins?|skeleton|creepy|goblins?|boo)\b/i, 'autumn'],
  [/\bbirthday\b/i, 'birthday'],
  [/\b(new year|celebrat\w*)\b/i, 'party'],
  [/\b(cookies?|gingerbread|cand(y|ies))\b/i, 'cookie'],
  [/\bice cream\b/i, 'icecream'],
  [/\b(hungry|eating|food|broccoli|pickle|peas|potato\w*|pasta|spaghetti|pizza|milkshake\w*|buns?|bake|muffin|soup|lasagna|peanut butter|fruit|strawberry)\b/i, 'meal'],
  [/\bhumpty dumpty\b/i, 'egg'],
  [/\b(abc\w*|alphabet|phonics)\b/i, 'alphabet'],
  [/\b(count\w*|numbers?|adding|how many|months|days of the week|steps)\b/i, 'numbers'],
  [/\b(rain\w*|storm\w*|weathers?|colors?|blue|pink|green|red yellow|golden sun|sunny|seasons?|crayons?|shapes?)\b/i, 'rainbow'],
  [/\b(sports?|hockey|ball game|jump rope|beanbag)\b/i, 'sport'],
  [/\b(forest|treetop\w*|nature|mountains?|trees?|acorns?|leaves|camping|grass|outside)\b/i, 'forest'],
  [/\b(mystery box|surprise|gifts?)\b/i, 'mystery'],
  [/\b(picture|say cheese)\b/i, 'camera'],
  [/\b(bubbles?|soap)\b/i, 'bubble'],
  [/\b(teeth|tooth)\b/i, 'brush'],
  [/\b(bath|wash\w*|scrubbity|clean up|potty|toilet)\b/i, '2081794946'],
  [/\b(twinkle|star light|star bright|little star)\b|きらきらぼし/i, '1451396976'],
  [/\b(bed\w*|sleep\w*|nap|dream\w*|goodnight|good night|hush|rock-a-bye)\b/i, '3391644303'],
  [/\b(goodbye|bye bye|see you)\b/i, '2165430883'],
  [/\b(friend\w*|hello|hi|thank\w*|name|valentine|peekaboo|heart|share|i like you|together|skidamarink|happy face|hide and seek)\b/i, 'friends'],
  [/\b(family|grandparents?|mother|mommy)\b/i, '1451401320'],
  [/\b(hands?|fingers?|clap\w*|thumbkin|head shoulders|rock scissors paper|open shut|pat-a-cake)\b/i, '2096688937'],
  [/\b(school|classroom|blackboard|read|learn|books?|draw)\b/i, '2082151356'],
  [/\b(band|instruments?)\b/i, 'band'],
  [/\b(move|disco|stomp|jump|active|circle time|looby loo|stand up)\b/i, 'move'],
  [/\b(habits?|routines?|this is the way)\b/i, 'habits'],
  [/\b(walk\w*|shoes|boots|dressed|line up|trip)\b/i, '1451396951']
];

function artwork(key) {
  const classic = /^\d+$/.test(key);
  const filename = key + '.jpg';
  return {
    cover: '/nursery/assets/' + (classic ? 'covers/' : 'sss-covers/') + filename,
    coverUrl: 'https://pocket.bornforthis.cn/assets/' + (classic ? 'nursery-covers/' : 'sss-covers/') + filename
  };
}

const categoryThemes = {
  '交通与出行': 'truck', '动物与自然': 'animals', '字母数字与认知': 'numbers',
  '律动与身体': 'move', '生活与习惯': 'habits', '经典儿歌与童谣': 'storybook',
  '晚安与摇篮曲': '3391644303', '节日与庆祝': 'party', '官方合作作品': 'band'
};

function getSssCover(title, category) {
  const songName = String(title || '').split(/\||\s+and (?:more|other)\b|\s+\+\s+more\b/i)[0];
  const theme = themes.find(entry => entry[0].test(songName));
  const key = theme ? theme[1] : (Object.prototype.hasOwnProperty.call(categoryThemes, category) ? categoryThemes[category] : 'music');
  return artwork(key);
}

function getAlbumCover(albumId) {
  if (albumId === 'sss-audio') return artwork('album-radio');
  if (albumId === 'sss-video') return artwork('album-stage');
  return artwork('album-childhood');
}

module.exports = { getSssCover, getAlbumCover };
