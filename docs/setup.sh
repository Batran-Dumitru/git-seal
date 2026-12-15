# Sourced by docs/demo.tape: a throwaway repo, my key in .env, a teammate's agent key in .env.teammate
repo=$PWD
export GIT_SEAL_ENV=$repo/.env TEAMMATE=$repo/.env.teammate GIT_CONFIG_GLOBAL=/dev/null
alias git-seal="node $repo/src/cli.ts"
demo=$(mktemp -d) && mkdir "$demo/shop" && cd "$demo/shop" && git init -q -b main
git config user.name demo && git config user.email demo@example.com
