#!/bin/bash

# The Vault - Sponsor Maintenance Tool
# For Fedora 43+

PROJECT_DIR=$(cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
BACKUP_DIR=${BACKUP_DIR:-/mnt/backups/thevault}

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m' # No Color

echo -e "${RED}--- THE VAULT SPONSOR TOOL ---${NC}"

case "$1" in
  backup|clean)
    cd -- "$PROJECT_DIR" || exit 1
    database_url=$(node -r dotenv/config -p 'process.env.DATABASE_URL || "file:./dev.db"' dotenv_config_quiet=true) || exit 1
    exec python3 scripts/maintenance.py "$1" "$database_url" "$BACKUP_DIR"
    ;;
  restart)
    echo "Restarting Studio Services..."
    sudo systemctl restart vault.service
    sudo systemctl restart vault-worker.service
    echo -e "${GREEN}Services cycling.${NC}"
    ;;
  ip)
    echo "Scanning LAN for new IP..."
    if [[ "$OSTYPE" == "darwin"* ]]; then
      IP_ADDR=$(ipconfig getifaddr en0 || ipconfig getifaddr en1)
    else
      IP_ADDR=$(hostname -I | awk '{print $1}')
    fi
    echo -e "Current Local Entry Point: ${GREEN}http://$IP_ADDR:3000${NC}"
    ;;
  *)
    echo "Usage: $0 {backup|clean|restart|ip}"
    exit 1
esac

exit 0
