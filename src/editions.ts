/**
 * Board editions. An edition changes names, card wording and a few log phrases, never the
 * rules: prices, rents, colour groups and card effects always come from board-data.ts.
 * Names are listed by board position (0-39); card texts are in the same order as the cards there.
 */
import { squares, chanceCards, communityChestCards } from './board-data';

export type EditionId = 'classic' | 'christmas' | 'memphis';

interface Edition {
  name: string;
  squares: string[];
  chance: string[];
  communityChest: string[];
  /** What the four railroad squares are called as a set. */
  rides: string;
  jail: { sent: string; free: string; stay: string; leave: string };
}

const classic: Edition = {
  name: 'Classic',
  squares: squares.map(s => s.name),
  chance: chanceCards.map(c => c.text),
  communityChest: communityChestCards.map(c => c.text),
  rides: 'railroad',
  jail: { sent: 'is sent to jail', free: 'got out of jail', stay: 'remains in jail', leave: 'to get out of jail' },
};

const christmas: Edition = {
  name: 'Christmas',
  squares: [
    'GO', 'Coal Lump Lane', 'Stocking Stuffer', 'Burnt Cookie Court', 'Gift Wrap Tax',
    'Sleigh Station', 'Snowball Street', 'Secret Santa', 'Icicle Alley', 'Skating Pond',
    'Naughty List', 'Candy Cane Lane', 'String Lights Co.', 'Sugarplum Street', 'Gumdrop Avenue',
    'Toy Train Line', 'Gingerbread Row', 'Stocking Stuffer', 'Eggnog Avenue', 'Cocoa Corner',
    'Cozy Fireside', 'Sweater Street', 'Secret Santa', 'Ribbon Road', 'Mistletoe Square',
    'Reindeer Express', 'Jingle Bell Lane', "Caroler's Corner", 'Snowmelt Works', 'Starlight Avenue',
    'Go To Naughty List', 'Evergreen Avenue', 'Holly Hill', 'Stocking Stuffer', 'Tinsel Terrace',
    'Ski Lift', 'Secret Santa', "Santa's Workshop", 'Shipping Fee', 'North Pole',
  ],
  chance: [
    'Santa spotted overhead! Advance to GO. Collect $200.',
    'Someone is waiting under the mistletoe. Advance to Mistletoe Square. If you pass GO, collect $200.',
    'Follow the peppermint. Advance to Candy Cane Lane. If you pass GO, collect $200.',
    'The lights went out! Advance to the nearest utility. If unowned, you may buy it. If owned, pay the owner ten times the dice.',
    'Hitch a ride with the reindeer. Advance to the nearest ride. If unowned, you may buy it. If owned, pay the owner double.',
    "You found $50 in last winter's coat. Collect $50.",
    'Get Off the Naughty List Free. Keep this card until you need it.',
    'You slipped on the ice. Go back 3 spaces.',
    'You peeked at the presents. Go to the Naughty List. Do not pass GO, do not collect $200.',
    'Time to hang the lights. Pay $25 per house and $100 per hotel.',
    'You forgot the batteries. Pay $15.',
    'The sleigh is loading. Advance to Sleigh Station. If you pass GO, collect $200.',
    'Special delivery! Fly straight to the North Pole.',
    'You drew the whole table for Secret Santa. Pay each player $50.',
    'Your holiday bonus came through. Collect $150.',
    'You won the ugly sweater contest. Collect $100.',
  ],
  communityChest: [
    "It's Christmas morning! Advance to GO. Collect $200.",
    'Santa checked his list twice and you came out nice. Collect $200.',
    'Too many candy canes. Pay the dentist $50.',
    'Your cookie stand sold out. Collect $50.',
    'Get Off the Naughty List Free. Keep this card until you need it.',
    'You shook every box under the tree. Go to the Naughty List. Do not pass GO, do not collect $200.',
    'Your light show is the talk of the town. Collect $50 from every player.',
    'Your Christmas club account paid out. Collect $100.',
    'You returned a gift for store credit. Collect $20.',
    'You led the caroling. Collect $10 from every player.',
    'Grandma slipped cash in your card. Collect $100.',
    'The whole family is coming to dinner. Pay $100.',
    'Last-minute shopping spree. Pay $150.',
    "You shoveled the neighbor's driveway. Collect $25.",
    'Your inflatable snowmen need new fans. Pay $40 per house and $115 per hotel.',
    'Your snowman took second place. Collect $10.',
    'You found the present everyone forgot. Collect $100.',
  ],
  rides: 'ride',
  jail: { sent: 'is put on the Naughty List', free: 'got off the Naughty List', stay: 'stays on the Naughty List', leave: 'to get off the Naughty List' },
};

const memphis: Edition = {
  name: 'Memphis',
  squares: [
    'GO', 'Summer Avenue', 'Grind', 'Lamar Avenue', 'Sales Tax',
    'Central Station', 'Broad Avenue', 'Grit', 'Cooper-Young', 'Overton Square',
    '201 Poplar', 'South Main', 'Light & Gas', 'Crosstown Concourse', 'Victorian Village',
    'Main Street Trolley', 'Royal Studios', 'Grind', 'Sun Studio', 'Stax Museum',
    'Tom Lee Park', 'Overton Park', 'Grit', 'Memphis Zoo', 'Liberty Bowl',
    'Memphis Airport', 'AutoZone Park', 'Orpheum Theatre', 'Aquifer Water', 'The Peabody',
    'Go To 201', 'Shelby Farms', 'Mud Island', 'Grind', 'The Pyramid',
    'Beale Street Landing', 'Grit', 'Graceland', 'Wheel Tax', 'Beale Street',
  ],
  chance: [
    'Green lights all the way down Poplar. Advance to GO. Collect $200.',
    'The Tigers are home. Advance to Liberty Bowl. If you pass GO, collect $200.',
    "It's Trolley Night. Advance to South Main. If you pass GO, collect $200.",
    'Storm knocked the power out. Advance to the nearest utility. If unowned, you may buy it. If owned, pay the owner ten times the dice.',
    'Catch a ride. Advance to the nearest transit stop. If unowned, you may buy it. If owned, pay the owner double.',
    'Your dry rub placed at the barbecue contest. Collect $50.',
    'Get Out of 201 Free. Keep this card until you need it.',
    'You missed your exit on the 240 loop. Go back 3 spaces.',
    'Go to 201 Poplar. Do not pass GO, do not collect $200.',
    'Storm limbs on every roof. Pay $25 per house and $100 per hotel.',
    'A pothole got your tire. Pay $15.',
    'The City of New Orleans is boarding. Advance to Central Station. If you pass GO, collect $200.',
    'The blues are calling. Walk on down to Beale Street.',
    'You bought ribs for the whole table. Pay each player $50.',
    'Your loan on the South Main building came through. Collect $150.',
    'You won the Elvis contest in a borrowed jumpsuit. Collect $100.',
  ],
  communityChest: [
    'Sunday drive down Riverside. Advance to GO. Collect $200.',
    'A record you cut years ago got sampled. Collect $200.',
    'Checkup in the Medical District. Pay $50.',
    'Your band packed the club on Beale. Collect $50.',
    'Get Out of 201 Free. Keep this card until you need it.',
    'Go to 201 Poplar. Do not pass GO, do not collect $200.',
    'Opening night at the Orpheum. Collect $50 from every player for seats.',
    'Overtime on the night sort at the airport. Collect $100.',
    'Credit on your utility bill. Collect $20.',
    "It's your birthday and the whole block came. Collect $10 from every player.",
    'You resold your Grizzlies tickets. Collect $100.',
    'Hospital bill. Pay $100.',
    'School clothes for everybody. Pay $150.',
    'You parked cars in your yard on game day. Collect $25.',
    'Every porch needs paint. Pay $40 per house and $115 per hotel.',
    'Your duck came in second at the Peabody. Collect $10.',
    'Your auntie left you $100. Collect $100.',
  ],
  rides: 'transit',
  jail: { sent: 'is sent to 201 Poplar', free: 'got out of 201 Poplar', stay: 'is still at 201 Poplar', leave: 'to get out of 201 Poplar' },
};

export const EDITIONS: Record<EditionId, Edition> = { classic, christmas, memphis };

/** A known edition id, or undefined for anything else a browser might send. */
export function editionId(raw: unknown): EditionId | undefined {
  return typeof raw === 'string' && Object.hasOwn(EDITIONS, raw) ? raw as EditionId : undefined;
}
