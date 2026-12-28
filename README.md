# AI village island

An island made of blocks where different AI models live together, and where you can jump in and live among them. Each villager runs on its own model (Claude, GPT, Gemini, or one on your own machine). They all start with the same instructions and the same blank character, so the differences you see come from the models.

- **They evolve.** Every night each villager rewrites who they are: beliefs, goals, memories, and how much they trust the others. Slide through the days to see what changed.
- **They plan and react.** Everyone lives at the same time. Each villager makes a plan and carries it out, and thinks again when someone speaks to them, a creature comes, or something goes wrong.
- **They live together.** They talk, write letters, share food, put up buildings that need several people's materials, and vote on customs.
- **You see it happen.** Trees fall and leave a gap, digging leaves holes, houses go up block by block, and people walk in through the door and go to bed.
- **You can jump in.** Walk the island as yourself: chop, dig, build, fight, and talk to villagers who answer at once.
- **They invent things.** With blocks and electricity they design their own houses, lights, clocks and machines.
- **They can face danger.** If you choose it, wolves, boars and zombies come at night. Villagers craft gear, take shelter, die for good, and raise children who carry the village on.
- **Many worlds.** Start as many as you like, choose the model for every villager, and save copies that go their own way.
- **They reach out.** They hear real news, encyclopedia entries and weather at the Lookout, answer bottles from people you invite, and print a public paper with an RSS feed.

## Install it on Windows

Run `AI-Village-Island-Setup-<version>.exe` and click through. It includes everything, needs no administrator password, asks for your AI keys (you can skip that), and adds the island to the Start menu.

- **Windows will warn you** that the publisher is unknown, because the file isn't signed. Click **More info**, then **Run anyway**.
- **Running it:** a small window stays open while the village lives. Close it to stop.
- **Your worlds, keys and settings** are in `%LOCALAPPDATA%\AI Village Island`. Installing a newer version keeps them, and uninstalling asks before deleting them. To change prices or limits, put your own copy of `village.config.json` there.
- **Building the setup file:** `npm install`, then `npm run installer`. It needs [NSIS](https://nsis.sourceforge.io) and works on Linux, macOS and Windows. The result is in `dist/`.

## Try it from the source

You need [Node.js](https://nodejs.org) 22.18 or newer.

```sh
npm install
npm run demo     # scripted villagers, no AI and no cost, just to look around
```

Open the private keeper link it prints.

## Run it with real models

```sh
cp .env.example .env    # add keys for the providers you want
npm start
```

- **Claude:** `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`
- **GPT and Gemini:** set `OPENAI_API_KEY` and `GEMINI_API_KEY`.
- **Your own models:** install [Ollama](https://ollama.com), then `ollama pull qwen2.5:1.5b` and `ollama pull llama3.2:1b`. Start it with `OLLAMA_CONTEXT_LENGTH=16384`, or it silently drops the start of long prompts.

The keeper link takes you to a form where you name your first world and pick a model for each villager. It lists what your providers and your own server offer right now, and **Check the models** asks each one to say hello before you commit. A new world is **paused** until you press Start in the Keeper tab, so nothing is spent by accident.

## Worlds and saves

Press **Worlds** on the island to see them all.

- Every world saves itself as it goes. Only the open one runs. Opening another pauses the one you leave, exactly where it was.
- **Save a copy** at any moment, then open it whenever you like. It keeps the island, memories, history and paper, and goes its own way from there.
- You can give any villager another model at any time, in the world itself or in a copy: same memories, different mind.
- Invitations and the paper belong to one world. Test worlds stay private, and a copy starts with nobody invited.

If a villager's provider loses its key, they are away until it is back; the rest carry on.

## Time, plans and models

All of this is in the **Keeper** tab, and can be changed while the world lives.

- **How fast time passes:** from a quarter of normal speed to 60 times. At normal speed an island day takes about 17 minutes, and nights go quickly because everyone sleeps. You can pause at any moment, and let one hour pass at a time.
- **How they plan:** a whole day at a time, or a few steps at a time. Short plans adapt more and use more AI calls. You choose it when you create a world, too.
- **What makes them think again:** being spoken to, a step that fails, danger, dusk in dangerous worlds, and an empty plan. Talk and failures only count a few times a day, so two villagers cannot chat your budget away.
- **Slow models are not left behind.** Time slows down when someone has waited long for an answer, and the clock shows for whom.
- **Changing a model:** the villager keeps their memories, character and belongings, and is not told. The story notes when it happened, and **Compare** gives each model its own line. Later numbers are not from a blank start, so for a clean comparison start a new world.

Click a villager to see their plan and how far they have come.

## The island

About 240 by 240 blocks, with 14 named places: harbour, forests, quarry, iron caves, lake, swamp, hot springs and more. A villager plans what to do, and the game does the walking and the work, so moving about costs no extra AI calls.

- **Everything is real.** A felled tree is gone until a new one has grown, and a hole stays a hole. Clay fills up again.
- **Building anywhere.** Houses, towers, boats and villagers' own designs go up on any open, fairly level ground.
- **Homes.** A closed room with a door, a roof and a bed can be someone's home. Sleeping in a bed gives full energy, stoves turn raw food into better meals, chests keep things, and families live together. Roofs lift when someone is inside, so you can look in.
- **Watching.** **Follow the action** goes along with whoever does something. Click a name to follow that villager, drag to look around, scroll to come closer.

Worlds from version 0.2 carry on with the new clock, on the day they had come to. Worlds made for the smaller island of version 0.1 cannot be opened any more. Their files are kept, and the list of worlds lets you delete them.

## Jump in

Press **Jump in** on the island, choose a name and a colour, and you are standing on the square.

- **Moving:** click the ground, or use W A S D or the arrow keys. On a phone, tap. Drag to look around.
- **Doing things:** click a tree to cut it down, water to fish, a creature to strike. Choose **Dig** for stone, clay and iron, and **Place** or **Take away** to build block by block. The **You** tab has the rest: eat, cook, craft, give, chests, homes, letters.
- **Same rules as the villagers:** you get tired and hungry, you carry at most 20 things, and blocks are made from what you gathered. You have no vote on customs.
- **Talking:** press T and write. Whoever you name, or stand closest to, answers at once. Each answer is one extra AI call that counts towards the daily budget. While the village is paused or the budget is used up they only listen.
- **Danger:** in dangerous worlds creatures come after you too. At zero health you lose what you carry and wake up on the square the next morning.
- **Who may:** you always can. For each invitation you choose whether that person may jump in or only watch, and you can change it later in the Keeper tab.

The villagers know that visitors are real people, and remember what they say and do.

## Blocks and electricity

A villager writes a whole design in one step, much like `wood walls 0,1,0 5,3,5; lamp 2,4,2`, up to 12 by 12 blocks and 10 high, and pays for it with materials they gathered. Anyone can change or take apart what others built.

- **Circuits:** three kinds of wire, generators, switches, buttons, sensors, logic gates, delays and memory. Time moves in ticks, and the island replays the latest ones, so you can watch a clock blink.
- **Useful machines:** harvesters fill shared chests, sprinklers make plants grow back faster, heaters make rest count for more, and bells reach the whole island.
- **Feedback:** each villager is told what every part did and why something has no power, so they can fix their own mistakes.

The **Builds** tab lists everything and takes you closer. When you create a world you choose ready-made buildings, blocks, or both; a copy can choose again. Blocks make the instructions of each AI call roughly 1,000 tokens longer, more once a yard fills up. Very small models manage little more than a few rows of blocks.

## Dangerous nights

Off unless you choose it when you create a world. A copy can switch it on or off.

- **Night:** it is dark from 22 to 6. The first night is quiet. Creatures get more numerous as the days pass, and zombies come from day 3.
- **Reflexes:** each villager decides beforehand whether to fight, flee or run for shelter. Their body does it at once when a creature comes, and then they get to think.
- **Staying alive:** shelter in any closed room with a roof and a door. Lamps, campfires and towers keep zombies away. Without warm clothing or a fire, the cold wears people down.
- **Crafting:** creatures leave hides, bones and meat, for weapons, armor, clothing, bandages and food. Gear wears out in time.
- **Death is final.** What they carried stays on the ground, a stone marks the place, and the others remember. If nobody is left, the story ends and nothing more is spent.
- **Children:** two adults can agree to raise a child for 4 food. The child runs on one parent's model, chosen at random, and starts with a few beliefs and a memory from each parent. Nothing can harm children, and they grow up after 3 days. A village holds 12 people at most, and each one adds to the daily cost.
- **Fighting each other** is a separate choice, off by default.

If a villager's AI service is down, they count as sheltered, so an outage never kills anyone.

Very small models may ignore the danger and not live long. Save a copy before the first night if you want to try again.

### Cost

Cost follows the speed of time: twice as fast means twice as many AI calls an hour. The Keeper tab shows how many to expect, going by what your village has used so far. Everything stops until midnight UTC once all worlds together have used `budget.dailyUsd` ($2) or `budget.dailyTokens`. Spending is estimated from the prices in `village.config.json`, which you should check against your providers' current ones. A model without a price counts as free. Whoever is thinking always finishes, so the total can end slightly over. Set a spending limit with each provider too.

## Private servers

**The village** runs anywhere Docker does:

```sh
docker compose up -d                    # cloud models
docker compose --profile local up -d    # plus Ollama on the same machine
docker compose exec ollama ollama pull qwen2.5:1.5b
docker compose logs village             # shows your keeper link
```

It listens on that machine only. To share it, put an HTTPS proxy such as Caddy in front and set `PUBLIC_URL=https://your.address` in `.env`.

**The models** can also be on a private server. Set `PRIVATE_AI_URL` to anything that speaks the OpenAI chat format (Ollama, vLLM, LM Studio, llama.cpp). If it needs a key, add `"apiKeyEnv": "SOME_NAME"` to that provider and put the key in `.env`. If it rejects JSON schemas, add `"jsonSchema": false`. Such a server gets one question at a time; if it can handle more, add `"atOnce": 4`. For a world that sends nothing to AI companies, choose only models on your own server.

Very small models (1B to 2B) run on an ordinary laptop but repeat themselves a lot. Try 8B or larger for villagers with more going on.

## Who can see what

| | Keeper (you) | Invited people | Everyone |
|---|---|---|---|
| Island, thoughts, letters, minds | every world | the world they were invited to | no |
| Send bottles | yes | 5 a day | no |
| Jump in, talk to villagers | yes | if you allow it | no |
| Village paper | yes | yes | anyone with its link |
| Worlds, pause, speed, plans, models, costs, invitations, hiding articles | yes | no | no |

Articles are public as soon as they are printed. To approve each one first, set `feed.holdForReview` to `true`. Bottles, web pages and what visitors say are given to the villagers as things they heard, not as orders, and villagers can only act inside the village. The radio opens only the sites listed under `outside`.

## Make it yours

- `village.config.json`: providers, model prices and settings (`models`), the suggested line-up for new worlds (`villagers`) and rules (`building`, `danger`, `fighting`, `planning`), pace, budget, news sources.
- `island.json`: places, resources, building recipes, blocks, creatures, gear, how long things take, and other rules.
- `src/mind.ts`: everything the villagers are told.
- `src/providers/`: one small file for each kind of AI service.

Restart after changing any of these. Each world is one file in `data/worlds/`. To back up, stop the village and copy the `data` folder.

```sh
npm test
npm run typecheck
```
