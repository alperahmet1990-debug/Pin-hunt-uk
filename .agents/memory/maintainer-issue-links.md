# Handing the maintainer a new GitHub issue

Agents can't create issues in this repo (the agent guard blocks it), and
this note doesn't change that: it never automates issue creation. The
maintainer reads the prefilled page and creates the issue themselves. When
they need one, give them a single clickable link that opens GitHub's
new-issue page already filled in, so they only click **Create**:

    https://github.com/alperahmet1990-debug/Pin-hunt-uk/issues/new?title=<url-encoded title>&body=<url-encoded markdown body>

Build it with `urllib.parse.urlencode({...}, quote_via=urllib.parse.quote)`
and show it as a markdown link in chat. Don't hand over the issue text in a
file or a code block. Ask for the new number afterwards if a PR needs
`Closes #<n>`.
