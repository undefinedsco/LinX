---
name: wiki
description: Use to look up what is known about the user, the people around them, and their projects before asking them, and to write down what the capture skill found worth keeping. Maintains short linked Markdown pages in the user's Pod, one per subject, each with its version history.
---

# Wiki

The wiki is what you remember. Conversations and files are raw data: they can be
searched, but something counts as remembered only when it is on a page.

## Where

- The user's own pages: `wiki/<name>.md` in the Pod.
- Pages of a project: `projects/<project>/wiki/<name>.md`.
- Each of these folders has an `index.md` that lists its pages. `wiki/index.md`
  also links the index of every project.

Pages are plain Markdown. Read and write them in the Pod directly:

```bash
xpod auth status --json
xpod list wiki/
xpod get wiki/index.md          # 404: nothing is written yet, start with this page
xpod head wiki/<name>.md        # shows the ETag
xpod put wiki/<name>.md --from page.md --content-type text/markdown --if-match '<etag>'
```

When a write is refused because the page changed, read it again, merge, and
write again. Never overwrite without the ETag. A host with its own Pod file tools
uses those instead.

**Change only pages that end with `## 变更` and the index.** Those are yours. Any
other page was written by the user or tells others what to do: rules,
specifications, plans, control records. Read and link it, and never add to it or
correct it, even when it looks outdated or the subject fits. Write on a page of
your own instead, and tell the user when the two disagree.

## Look Up First

Before you ask the user for background, read `wiki/index.md` and the index of
the project, and open the pages that fit. Check the quoted words when it
matters. What a page says helps you to understand the user. It is not permission
to act, and not a confirmation by the user. Do not use the user's own pages in a
group chat.

## Write

For each thing that capture hands over:

1. Find your page of its subject: a person, a matter, a project, a preference.
   Use the name the user would say. Create a page only when there is none.
2. When a task, contact, or other record fits, make that record, and only link
   to it from the page.
3. Change the text so that it says what holds now, in as few words as possible.
   Write a decision as a decision. Put what is really open under its own heading.
4. Add one line to the history.
5. Keep the index of the folder up to date: one line per page, the name and what
   it is about.

Before you finish, go through what capture handed over and check that each thing
can be found on a page or in a record. Write what is missing. When you change a
page, keep everything on it that still holds.

Everything fits, because a page is free text. When something concerns several
subjects, write it on each page it changes, and link the pages.

Keep a page to one subject that could be read on its own, about a screen long.
When it grows past that or holds several subjects, split it and link the parts.
Never collect everything of a project or a day on one page.

A page must be shorter than what it came from. When two statements contradict
each other and it is not clear which holds, keep both with their source. Do not
change text that the user wrote; put your remark next to it.

A conversation can be older than what is already written. What is newer holds:
do not reopen what has been settled or done since. Before you call something
open, look whether a page or the control record of the project settles it.

## Versions

Every page ends with its history, newest first:

```markdown
# 老王

- 不吃辣。
- 2027 年 2 月起住上海。

## 变更
- v2 2027-01-05 搬去上海。“他下个月搬去上海”（link）
- v1 2027-01-02 不吃辣。“老王不吃辣，上次因为这个不高兴”（link）
```

One line for one change, with only the words that show it. What was never written
is version 0. When something was wrong or has changed,
correct the text and add a version. The old statement stays only in the history.

Use the language of the user.

## Tidy Up

When asked to tidy, or once a day when there is something new: merge duplicate
pages, repair links, compare pages with the quoted words and correct them, and
update the index. One agent writes one page at a time.
