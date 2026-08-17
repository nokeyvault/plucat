# Docker Compose Network and Port Viewer

> Everything reaches everything. See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.

- Canonical page: https://www.cloudopstoolkit.com/compose-network-viewer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A flat stack

Both services share one network, and one port is bound to every interface

```
services:
  web:
    image: nginx
    ports:
      - "8080:80"
  db:
    image: postgres:16
    expose:
      - "5432"
```

Produces: `COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE`

### Separated networks

The frontend genuinely cannot reach the database, and the database has no egress

```
services:
  web:
    image: nginx
    networks: [front]
  db:
    image: postgres:16
    networks: [back]
networks:
  front: {}
  back:
    internal: true
```

Produces: `COMPOSE_NET_INTERNAL_BLOCKS_EGRESS`

## Common mistakes

### Assuming a service is private because its port is not published

**Why it goes wrong.** Publishing is about the host. Every other container on the same network reaches it on any port it listens on.

**Instead.** Put it on a separate network that only its consumers join.

### Using expose to restrict access

**Why it goes wrong.** It is documentation. It neither opens a port on the host nor limits what containers can reach.

**Instead.** Use networks for isolation and ports for host access.

### Publishing a database port with no host address

**Why it goes wrong.** It binds every interface and reaches past the host firewall, so on a public host it is a database on the internet.

**Instead.** Write "127.0.0.1:5432:5432".

## Others in Docker

- [Docker Network Subnet Calculator](https://www.cloudopstoolkit.com/docker-network-subnet-calculator.md): Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.
- [Docker Image Manifest Viewer](https://www.cloudopstoolkit.com/docker-manifest-viewer.md): Read a Docker or OCI image manifest: which platforms it covers, and why the unknown/unknown entries are attestations rather than faults.
- [Docker Image Config Viewer](https://www.cloudopstoolkit.com/docker-image-config-viewer.md): Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
