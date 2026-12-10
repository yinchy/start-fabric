**Before you start, fork the [yinchy/start-fabric](https://github.com/yinchy/start-fabric) repository to your own GitHub account.** Every step below uses your fork, so replace `<your-github-id>` with your GitHub username.

Two sites are involved. GitHub issues the token, and Cloudflare stores it for the Worker. The Worker code that sends the JSON to GitHub still has to be in the repo; these steps only give that code permission to commit.

**On [github.com](http://github.com), create the token**

1. Open [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new). The same page is your profile picture, then **Settings**, **Developer settings**, **Personal access tokens**, **Fine-grained tokens**, **Generate new token**.

2. Name it, and set an expiration.

3. Set **Resource owner** to `<your-github-id>`, your own GitHub account.

4. Set **Repository access** to **Only select repositories**, and choose `start-fabric`.

5. Under **Permissions**, set **Contents** to **Read and write**. Leave the other permissions unset.

6. Click **Generate token** and copy the value. GitHub shows it only once.

**On [dash.cloudflare.com](http://dash.cloudflare.com), connect the repo and store the token**

1. Sign in at [[dash.cloudflare.com](http://dash.cloudflare.com)]([https://dash.cloudflare.com](https://dash.cloudflare.com)).

2. Go to **Workers & Pages**, then **Create**, and import the `<your-github-id>/start-fabric` fork. GitHub will ask you to install and authorize the **Cloudflare Workers & Pages** app on your account. Limit it to this repository.

3. Leave the build command empty, keep the deploy command as `npx wrangler deploy`, and deploy once so the Worker exists.

4. Open that Worker, then **Settings**, then **Variables and Secrets**. Add a secret named `GITHUB_TOKEN` and paste the token. This is the value the running Worker reads when the page saves. The token under **Settings**, then **Build** is Cloudflare's own deploy credential, and the Worker cannot use it to commit.

After the secret is saved, a save from the web app can commit the JSON to `main`. That commit triggers the same Cloudflare deploy as a normal push. When the expiration date arrives, repeat the GitHub step and replace the secret.

Once setup is done, see [using-the-editor.md](using-the-editor.md) to start editing.
