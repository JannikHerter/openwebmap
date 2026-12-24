#include "gtest/gtest.h"

#include "nigiri/loader/gtfs/load_timetable.h"
#include "nigiri/loader/init_finish.h"
#include "nigiri/rt/create_rt_timetable.h"
#include "nigiri/rt/gtfsrt_resolve_run.h"
#include "nigiri/rt/gtfsrt_update.h"
#include "nigiri/rt/rt_timetable.h"

#include "../raptor_search.h"
#include "./util.h"

using namespace nigiri;
using namespace nigiri::loader;
using namespace nigiri::loader::gtfs;
using namespace nigiri::rt;
using namespace date;
using namespace std::chrono_literals;

namespace {

constexpr auto const kDay = date::sys_days{2024_y / September / 2};

// One train T, 10:00 to 12:00, and one that is two trips: B1 from S3 to S4, then
// B2 to S5. In UTC.
mem_dir feed() {
  return mem_dir::read(R"__(
# agency.txt
agency_id,agency_name,agency_url,agency_timezone
AG,Agency,https://example.com,Etc/UTC

# calendar_dates.txt
service_id,date,exception_type
A,20240902,1

# routes.txt
route_id,agency_id,route_short_name,route_long_name,route_type
R,AG,1,,2

# stops.txt
stop_id,stop_name,stop_lat,stop_lon
S1,Stop 1,48.0,7.0
S2,Stop 2,49.0,7.0
S3,Stop 3,50.0,7.0
S4,Stop 4,51.0,7.0
S5,Stop 5,52.0,7.0

# trips.txt
route_id,service_id,trip_id,block_id
R,A,T,
R,A,B1,B
R,A,B2,B

# stop_times.txt
trip_id,arrival_time,departure_time,stop_id,stop_sequence
T,10:00:00,10:00:00,S1,1
T,12:00:00,12:00:00,S2,2
B1,10:00:00,10:00:00,S3,1
B1,11:00:00,11:00:00,S4,2
B2,11:00:00,11:05:00,S4,1
B2,12:00:00,12:00:00,S5,2
)__");
}

struct cancel_after_delay : public testing::Test {
  cancel_after_delay() {
    tt_.date_range_ = {kDay - date::days{1}, kDay + date::days{2}};
    register_special_stations(tt_);
    load_timetable({}, source_idx_t{0}, feed(), tt_);
    finalize(tt_);
    rtt_ = rt::create_rt_timetable(tt_, kDay);
  }

  static transit_realtime::FeedMessage delayed(std::string const& trip = "T") {
    return test::to_feed_msg({{.trip_id_ = trip,
                               .delays_ = {{.seq_ = 1U,
                                            .ev_type_ = event_type::kDep,
                                            .delay_minutes_ = 5}}}},
                             kDay + 6h);
  }

  static void add_cancelled(transit_realtime::FeedMessage& msg,
                            std::string const& trip = "T") {
    auto* const e = msg.add_entity();
    e->set_id("cancelled " + trip);
    auto* const td = e->mutable_trip_update()->mutable_trip();
    td->set_trip_id(trip);
    td->set_schedule_relationship(
        transit_realtime::TripDescriptor_ScheduleRelationship_CANCELED);
  }

  void update(transit_realtime::FeedMessage const& msg) {
    gtfsrt_update_msg(tt_, rtt_, source_idx_t{0}, "tag", msg);
  }

  std::size_t n_offered(direction const dir,
                        std::string_view const from = "S1",
                        std::string_view const to = "S2") {
    return (dir == direction::kForward
                ? test::raptor_search(tt_, &rtt_, from, to,
                                      "2024-09-02 09:30 UTC", dir)
                : test::raptor_search(tt_, &rtt_, to, from,
                                      "2024-09-02 12:30 UTC", dir))
        .size();
  }

  void expect_offered(std::size_t const n,
                      std::string_view const from,
                      std::string_view const to) {
    EXPECT_EQ(n, n_offered(direction::kForward, from, to)) << from << to;
    EXPECT_EQ(n, n_offered(direction::kBackward, from, to)) << from << to;
  }

  void expect_gone() {
    auto td = transit_realtime::TripDescriptor{};
    td.set_trip_id("T");
    auto const fr = frun{
        tt_, &rtt_,
        gtfsrt_resolve_run(kDay, tt_, &rtt_, source_idx_t{0}, td).first};
    ASSERT_TRUE(fr.valid());
    EXPECT_TRUE(fr.is_cancelled());
    EXPECT_EQ(0U, n_offered(direction::kForward));
    EXPECT_EQ(0U, n_offered(direction::kBackward));
  }

  timetable tt_;
  rt_timetable rtt_;
};

}  // namespace

TEST_F(cancel_after_delay, delayed_train_is_offered) {
  update(delayed());
  EXPECT_EQ(1U, rtt_.n_rt_transports());
  EXPECT_EQ(1U, n_offered(direction::kForward));
  EXPECT_EQ(1U, n_offered(direction::kBackward));
}

TEST_F(cancel_after_delay, one_message) {
  auto msg = delayed();
  add_cancelled(msg);
  update(msg);
  expect_gone();
}

TEST_F(cancel_after_delay, two_messages) {
  update(delayed());
  auto msg = transit_realtime::FeedMessage{};
  msg.mutable_header()->set_gtfs_realtime_version("2.0");
  msg.mutable_header()->set_timestamp(static_cast<std::uint64_t>(
      sys_seconds{kDay + 6h}.time_since_epoch().count()));
  add_cancelled(msg);
  update(msg);
  expect_gone();
}

TEST_F(cancel_after_delay, other_trip_of_the_block_runs) {
  auto msg = delayed("B2");
  update(msg);
  expect_offered(1U, "S3", "S4");
  expect_offered(1U, "S3", "S5");
  expect_offered(1U, "S4", "S5");

  add_cancelled(msg, "B1");
  update(msg);
  EXPECT_EQ(1U, rtt_.n_rt_transports());
  expect_offered(0U, "S3", "S4");
  expect_offered(0U, "S3", "S5");
  expect_offered(1U, "S4", "S5");

  add_cancelled(msg, "B2");
  update(msg);
  expect_offered(0U, "S4", "S5");
}

TEST_F(cancel_after_delay, first_trip_of_the_block_runs) {
  auto msg = delayed("B1");
  add_cancelled(msg, "B2");
  update(msg);
  expect_offered(1U, "S3", "S4");
  expect_offered(0U, "S3", "S5");
  expect_offered(0U, "S4", "S5");
}

// The last message counts, for the stops it names.
TEST_F(cancel_after_delay, updated_again) {
  auto msg = delayed();
  add_cancelled(msg);
  update(msg);
  update(delayed());
  expect_gone();

  update(test::to_feed_msg({{.trip_id_ = "T",
                             .delays_ = {{.seq_ = 1U,
                                          .ev_type_ = event_type::kDep,
                                          .delay_minutes_ = 5},
                                         {.seq_ = 2U,
                                          .ev_type_ = event_type::kArr,
                                          .delay_minutes_ = 5}}}},
                           kDay + 6h));
  expect_offered(1U, "S1", "S2");
}
