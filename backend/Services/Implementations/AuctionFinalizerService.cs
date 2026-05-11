using CanvasBid.Data.Repositories;
using CanvasBid.Models;
using CanvasBid.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace CanvasBid.Services.Implementations;

public class AuctionFinalizerService : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;

    public AuctionFinalizerService(IServiceScopeFactory scopeFactory)
    {
        _scopeFactory = scopeFactory;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            using var scope = _scopeFactory.CreateScope();
            var artworkRepository = scope.ServiceProvider.GetRequiredService<IArtworkRepository>();
            var bidRepository = scope.ServiceProvider.GetRequiredService<IBidRepository>();
            var notificationService = scope.ServiceProvider.GetRequiredService<INotificationService>();
            var signalRNotificationService = scope.ServiceProvider.GetRequiredService<SignalRNotificationService>();

            var endedAuctions = await artworkRepository.GetEndedAuctionsAsync();
            foreach (var artwork in endedAuctions)
            {
                if (artwork.Status != ArtworkStatus.Active && artwork.Status != ArtworkStatus.Approved)
                {
                    continue;
                }

                var highestBid = await bidRepository.GetHighestBidAsync(artwork.Id);
                if (highestBid != null)
                {
                    artwork.WinnerID = highestBid.BidderId;
                    artwork.finalPrice = highestBid.Amount;
                    artwork.Status = ArtworkStatus.Sold;
                    artwork.UpdatedAt = DateTime.UtcNow;

                    await notificationService.SendNotificationAsync(highestBid.BidderId,
                        $"You won '{artwork.Title}' for ${highestBid.Amount:F2}. Please check your purchase details.");

                    await signalRNotificationService.SendAuctionEndNotificationAsync(
                        artwork.Id,
                        highestBid.BidderId,
                        highestBid.Bidder.UserName,
                        highestBid.Amount);
                }
                else
                {
                    artwork.Status = ArtworkStatus.Expired;
                    artwork.finalPrice = 0m;
                    artwork.UpdatedAt = DateTime.UtcNow;
                }

                artworkRepository.Update(artwork);
            }

            await artworkRepository.SaveChangesAsync();

            await Task.Delay(TimeSpan.FromSeconds(30), stoppingToken);
        }
    }
}
